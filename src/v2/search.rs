use axum::{
    Json,
    extract::{Query, State},
};
use axum_extra::routing::TypedPath;
use maud::{DOCTYPE, Markup, PreEscaped, html};
use serde::{Deserialize, Serialize};

use crate::{
    AppState,
    auth::LoggedInUser,
    error::{Result, VbmError},
    util::Attachment,
    v2::{list::BOOT, zip::zip_named_objects},
};

const PAGE_DEFAULT: i64 = 200;
const PAGE_MAX: i64 = 1000;
const ZIP_MAX: i64 = 5000;

/// ClassJob row ids, as stored in replay.player_class
const JOBS: [&str; 44] = [
    "ADV", "GLA", "PGL", "MRD", "LNC", "ARC", "CNJ", "THM", "CRP", "BSM", "ARM", "GSM", "LTW",
    "WVR", "ALC", "CUL", "MIN", "BTN", "FSH", "PLD", "MNK", "WAR", "DRG", "BRD", "WHM", "BLM",
    "ACN", "SMN", "SCH", "ROG", "NIN", "MCH", "DRK", "AST", "SAM", "RDM", "BLU", "GNB", "DNC",
    "RPR", "SGE", "VPR", "PCT", "BST",
];

fn job_name(class: i16) -> Option<&'static str> {
    usize::try_from(class)
        .ok()
        .and_then(|c| JOBS.get(c))
        .copied()
}

/// Filters shared by the replay search and the zip download.
/// Every list is comma separated; numbers may be decimal or 0x hex.
/// A replay matches when it has at least one value from every list that is given.
#[derive(Debug, Default, Deserialize)]
pub struct Filters {
    pub ids: Option<String>,
    pub cfc: Option<String>,
    pub territory: Option<String>,
    pub oid: Option<String>,
    pub nameid: Option<String>,
    /// job / class ids, e.g. 21 for WAR
    pub class: Option<String>,
}

struct ParsedFilters {
    ids: Option<Vec<i32>>,
    cfc: Option<Vec<i32>>,
    territory: Option<Vec<i32>>,
    oid: Option<Vec<i32>>,
    nameid: Option<Vec<i32>>,
    class: Option<Vec<i32>>,
}

impl ParsedFilters {
    fn is_empty(&self) -> bool {
        self.ids.is_none()
            && self.cfc.is_none()
            && self.territory.is_none()
            && self.oid.is_none()
            && self.nameid.is_none()
            && self.class.is_none()
    }
}

fn parse_num(s: &str) -> Option<i32> {
    let s = s.trim();
    if let Some(h) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
        // oids are u32 in the replay but stored as int, so wrap the same way the upload does
        u32::from_str_radix(h, 16).ok().map(|v| v as i32)
    } else {
        s.parse::<i64>().ok().map(|v| v as u32 as i32)
    }
}

fn parse_list(name: &str, v: &Option<String>) -> Result<Option<Vec<i32>>> {
    let Some(v) = v.as_deref().filter(|v| !v.trim().is_empty()) else {
        return Ok(None);
    };
    v.split(',')
        .filter(|p| !p.trim().is_empty())
        .map(|p| {
            parse_num(p).ok_or_else(|| VbmError::BadRequest(format!("bad number {p:?} in {name}")))
        })
        .collect::<Result<Vec<_>>>()
        .map(Some)
}

impl Filters {
    fn parse(&self) -> Result<ParsedFilters> {
        Ok(ParsedFilters {
            ids: parse_list("ids", &self.ids)?,
            cfc: parse_list("cfc", &self.cfc)?,
            territory: parse_list("territory", &self.territory)?,
            oid: parse_list("oid", &self.oid)?,
            nameid: parse_list("nameid", &self.nameid)?,
            class: parse_list("class", &self.class)?,
        })
    }
}

#[derive(Debug, Serialize)]
pub struct Replay {
    pub id: i32,
    /// the replay's uuid, as stored in replay.path; the log is at /raw/{uuid}
    pub uuid: String,
    /// recorder's job abbreviation (WAR, BLM...) and level, when the classifier found them
    pub job: Option<&'static str>,
    pub level: Option<i16>,
    pub territories: Vec<i32>,
    pub cfcs: Vec<i32>,
    pub oids: Vec<i32>,
    pub nameids: Vec<i32>,
}

#[derive(Debug, Serialize)]
pub struct ReplayPage {
    pub replays: Vec<Replay>,
    /// pass as `before` to get the next page; absent on the last page
    pub next: Option<i32>,
}

#[derive(Debug, Deserialize)]
pub struct PageParams {
    pub before: Option<i32>,
    pub limit: Option<i64>,
}

async fn find(
    app: &AppState,
    f: &ParsedFilters,
    before: Option<i32>,
    limit: i64,
) -> Result<Vec<Replay>> {
    let rows = sqlx::query!(
        r#"SELECT r.id, r.path, r.player_class, r.player_level,
            array(SELECT DISTINCT t.territory FROM replay_territory t WHERE t.replay_id = r.id AND t.territory IS NOT NULL ORDER BY 1) AS "territories!: Vec<i32>",
            array(SELECT DISTINCT c.cfc FROM replay_cfc c WHERE c.replay_id = r.id AND c.cfc IS NOT NULL ORDER BY 1) AS "cfcs!: Vec<i32>",
            array(SELECT DISTINCT a.oid FROM replay_actor a WHERE a.replay_id = r.id AND a.oid IS NOT NULL ORDER BY 1) AS "oids!: Vec<i32>",
            array(SELECT DISTINCT a.nameid FROM replay_actor a WHERE a.replay_id = r.id AND a.nameid IS NOT NULL ORDER BY 1) AS "nameids!: Vec<i32>"
        FROM replay r
        WHERE ($1::int[] IS NULL OR r.id = ANY($1))
          AND ($2::int[] IS NULL OR EXISTS (SELECT 1 FROM replay_cfc c WHERE c.replay_id = r.id AND c.cfc = ANY($2)))
          AND ($3::int[] IS NULL OR EXISTS (SELECT 1 FROM replay_territory t WHERE t.replay_id = r.id AND t.territory = ANY($3)))
          AND ($4::int[] IS NULL OR EXISTS (SELECT 1 FROM replay_actor a WHERE a.replay_id = r.id AND a.oid = ANY($4)))
          AND ($5::int[] IS NULL OR EXISTS (SELECT 1 FROM replay_actor a WHERE a.replay_id = r.id AND a.nameid = ANY($5)))
          AND ($6::int[] IS NULL OR r.player_class::int = ANY($6))
          AND ($7::int IS NULL OR r.id < $7)
        ORDER BY r.id DESC
        LIMIT $8"#,
        f.ids.as_deref(),
        f.cfc.as_deref(),
        f.territory.as_deref(),
        f.oid.as_deref(),
        f.nameid.as_deref(),
        f.class.as_deref(),
        before,
        limit,
    )
    .fetch_all(&app.db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| Replay {
            id: r.id,
            uuid: r.path,
            job: r.player_class.and_then(job_name),
            level: r.player_level,
            territories: r.territories,
            cfcs: r.cfcs,
            oids: r.oids,
            nameids: r.nameids,
        })
        .collect())
}

#[derive(Deserialize, TypedPath)]
#[typed_path("/api/replays")]
pub struct ApiReplays;

/// Replays matching the filters, newest first.
pub async fn replays(
    _: ApiReplays,
    _: LoggedInUser,
    Query(filters): Query<Filters>,
    Query(paging): Query<PageParams>,
    State(app): State<AppState>,
) -> Result<Json<ReplayPage>> {
    let f = filters.parse()?;
    let limit = paging.limit.unwrap_or(PAGE_DEFAULT).clamp(1, PAGE_MAX);
    let replays = find(&app, &f, paging.before, limit).await?;
    let next = (replays.len() as i64 == limit)
        .then(|| replays.last().map(|r| r.id))
        .flatten();
    Ok(Json(ReplayPage { replays, next }))
}

#[derive(Debug, Serialize)]
pub struct Count {
    pub id: i32,
    pub count: i64,
}

/// Everything the search box can match on, with how many replays have each value.
/// Names are not stored, the page looks them up itself.
#[derive(Debug, Serialize)]
pub struct Facets {
    pub total: i64,
    pub cfcs: Vec<Count>,
    pub territories: Vec<Count>,
    pub nameids: Vec<Count>,
    pub classes: Vec<Count>,
}

#[derive(Deserialize, TypedPath)]
#[typed_path("/api/facets")]
pub struct ApiFacets;

pub async fn facets(
    _: ApiFacets,
    _: LoggedInUser,
    State(app): State<AppState>,
) -> Result<Json<Facets>> {
    let total = sqlx::query_scalar!(r#"SELECT COUNT(*) AS "n!" FROM replay"#)
        .fetch_one(&app.db)
        .await?;

    let cfcs = sqlx::query_as!(
        Count,
        r#"SELECT cfc AS "id!", COUNT(DISTINCT replay_id) AS "count!" FROM replay_cfc WHERE cfc IS NOT NULL GROUP BY cfc ORDER BY cfc"#
    )
    .fetch_all(&app.db)
    .await?;

    let territories = sqlx::query_as!(
        Count,
        r#"SELECT territory AS "id!", COUNT(DISTINCT replay_id) AS "count!" FROM replay_territory WHERE territory IS NOT NULL GROUP BY territory ORDER BY territory"#
    )
    .fetch_all(&app.db)
    .await?;

    let nameids = sqlx::query_as!(
        Count,
        r#"SELECT nameid AS "id!", COUNT(DISTINCT replay_id) AS "count!" FROM replay_actor WHERE nameid IS NOT NULL GROUP BY nameid ORDER BY nameid"#
    )
    .fetch_all(&app.db)
    .await?;

    let classes = sqlx::query_as!(
        Count,
        r#"SELECT player_class::int AS "id!", COUNT(*) AS "count!" FROM replay WHERE player_class IS NOT NULL GROUP BY player_class ORDER BY player_class"#
    )
    .fetch_all(&app.db)
    .await?;

    Ok(Json(Facets {
        total,
        cfcs,
        territories,
        nameids,
        classes,
    }))
}

#[derive(Debug, Deserialize)]
pub struct ZipParams {
    /// download file name without extension
    pub name: Option<String>,
}

#[derive(Deserialize, TypedPath)]
#[typed_path("/api/zip")]
pub struct ApiZip;

/// Zip of every replay matching the filters (same filters as /api/replays).
/// At least one filter is required so nobody zips the whole bucket by accident.
pub async fn zip(
    _: ApiZip,
    _: LoggedInUser,
    Query(filters): Query<Filters>,
    Query(params): Query<ZipParams>,
    State(app): State<AppState>,
) -> Result<Attachment> {
    let f = filters.parse()?;
    if f.is_empty() {
        return Err(VbmError::BadRequest("give at least one filter".into()));
    }

    let found = find(&app, &f, None, ZIP_MAX + 1).await?;
    if found.is_empty() {
        return Err(VbmError::NotFound("no replays match".into()));
    }
    if found.len() as i64 > ZIP_MAX {
        return Err(VbmError::BadRequest(format!(
            "more than {ZIP_MAX} replays match, narrow the search"
        )));
    }

    let entries = found.into_iter().map(|r| {
        // WAR100_<uuid>.log reads like the old folder names and stays unique
        let name = match (r.job, r.level) {
            (Some(j), Some(l)) => format!("{j}{l}_{}.log", r.uuid),
            _ => format!("{}.log", r.uuid),
        };
        (format!("blob/{}.log", r.uuid), name)
    });

    let name = params
        .name
        .as_deref()
        .map(|n| {
            n.chars()
                .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.'))
                .collect::<String>()
                .trim()
                .to_string()
        })
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "replays".into());

    Ok(Attachment::new(
        format!("{name}.zip"),
        zip_named_objects(app, entries.collect::<Vec<_>>().into_iter()),
    )
    .content_type("application/zip"))
}

#[derive(Deserialize, TypedPath)]
#[typed_path("/search")]
pub struct SearchPage;

/// The Fancy view; all of it is drawn by static/search.js from the JSON routes above.
pub async fn page(_: SearchPage, _: LoggedInUser) -> Markup {
    html! {
        (DOCTYPE)
        html {
            head {
                meta charset="utf-8";
                meta name="viewport" content="width=device-width, initial-scale=1";
                title { "vbm-upload search" }
                script { (PreEscaped(BOOT)) }
                style type="text/css" { (PreEscaped(include_str!("../../static/style.css"))) }
                script src="/static/theme.js" defer {}
                script src="/static/quality.js" defer {}
                script src="/static/search.js" defer {}
            }
            body.search {
                nav.top {
                    a href="/" { "vbm-upload" }
                    a href="/v1/list" { "v1 folders" }
                }
                main #app {
                    noscript { "The search page needs JavaScript." }
                }
            }
        }
    }
}
