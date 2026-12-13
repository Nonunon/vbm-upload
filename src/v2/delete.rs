use axum::extract::State;
use axum::response::Redirect;
use axum_extra::routing::TypedPath;
use serde::Deserialize;

use crate::AppState;
use crate::auth::LoggedInUser;
use crate::util::FilterCategory;

#[derive(Deserialize, TypedPath)]
#[typed_path("/delete/{category}/{id}")]
pub struct DeleteV2 {
    pub category: FilterCategory,
    pub id: i32,
}

pub async fn delete(
    DeleteV2 { category, id }: DeleteV2,
    _: LoggedInUser,
    State(app): State<AppState>,
) -> crate::error::Result<Redirect> {
    let deleted = sqlx::query!(r#"
        DELETE FROM replay WHERE
            ($1::int IS NULL OR EXISTS(SELECT 1 FROM replay_territory tt WHERE tt.replay_id = replay.id AND tt.territory = $1)) AND
            ($2::int IS NULL OR EXISTS(SELECT 1 FROM replay_cfc cfc WHERE cfc.replay_id = replay.id AND cfc.cfc = $2)) AND
            ($3::int IS NULL OR EXISTS(SELECT 1 FROM replay_actor a WHERE a.replay_id = replay.id AND a.oid = $3)) AND
            ($4::int IS NULL OR EXISTS(SELECT 1 FROM replay_actor a WHERE a.replay_id = replay.id AND a.nameid = $4))
            RETURNING path
    "#,
        if category == FilterCategory::Territory { Some(id) } else { None },
        if category == FilterCategory::CFC { Some(id) } else { None },
        if category == FilterCategory::OID { Some(id) } else { None },
        if category == FilterCategory::NameID { Some(id) } else { None },
    ).fetch_all(&app.db).await?;

    tokio::spawn(async move {
        let count = deleted.len();
        for result in deleted {
            if let Err(e) = app
                .s3
                .delete_object()
                .bucket(&app.bucket_name)
                .key(&result.path)
                .send()
                .await
            {
                warn!("failed to delete {}: {e:?}", result.path);
            }
        }

        info!("deleter processed {count} logs");
    });

    Ok(Redirect::to("/"))
}
