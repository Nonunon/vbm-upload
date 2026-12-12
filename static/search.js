/* Replay search for /search (the "Fancy" view).
 * One filter at a time (a duty, zone or enemy), as the API takes one category and one id:
 * /api/facets, /api/replays/{cfc|tt|nameid}/{id}, and /zip/{category}/{id} for downloads.
 * Names names come from XIVAPI and are cached
 * in localStorage (game data doesn't change under an id, so the cache never expires;
 * bump NAMES_KEY to throw it away). */
(() => {
  const app = document.getElementById("app");
  if (!app) return;

  /* ---------- small helpers ---------- */
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const hex = (n) => "0x" + (n >>> 0).toString(16).toUpperCase();
  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
  const fmt = (n) => n.toLocaleString("en-US");
  const store = {
    get(k, d) {
      try {
        return JSON.parse(localStorage.getItem(k)) ?? d;
      } catch {
        return d;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, JSON.stringify(v));
      } catch {}
    },
  };

  async function getJSON(url) {
    const r = await fetch(url, { credentials: "same-origin" });
    if (!r.ok) throw new Error(r.status + " " + (await r.text()).slice(0, 200));
    return r.json();
  }

  /* ---------- names from XIVAPI ---------- */
  const NAMES_KEY = "vbm.names.v1";
  const names = Object.assign({ cfc: {}, terr: {}, npc: {} }, store.get(NAMES_KEY, {}));
  const SHEETS = {
    cfc: {
      sheet: "ContentFinderCondition",
      fields: "Name,ContentType.Name,TerritoryType",
      pick: (f) => ({ n: f.Name || "", t: f.ContentType?.fields?.Name || "", z: f.TerritoryType?.row_id ?? f.TerritoryType?.value ?? 0 }),
    },
    terr: { sheet: "TerritoryType", fields: "PlaceName.Name", pick: (f) => ({ n: f.PlaceName?.fields?.Name || "" }) },
    npc: { sheet: "BNpcName", fields: "Singular", pick: (f) => ({ n: f.Singular || "" }) },
  };

  async function lookup(kind, ids) {
    const want = ids.filter((id) => !(id in names[kind]) && id > 0);
    if (!want.length) return false;
    const s = SHEETS[kind];
    const batches = [];
    for (let i = 0; i < want.length; i += 100) batches.push(want.slice(i, i + 100));
    let changed = false;
    const run = async () => {
      while (batches.length) {
        const b = batches.shift();
        const url = `https://v2.xivapi.com/api/sheet/${s.sheet}?rows=${b.join(",")}&fields=${encodeURIComponent(s.fields)}`;
        try {
          const j = await getJSON(url);
          const seen = new Set();
          for (const r of j.rows || []) {
            names[kind][r.row_id] = s.pick(r.fields || {});
            seen.add(r.row_id);
          }
          for (const id of b) if (!seen.has(id)) names[kind][id] = { n: "" };
          changed = true;
        } catch (e) {
          console.warn("xivapi lookup failed", kind, e);
        }
      }
    };
    await Promise.all([run(), run(), run()]);
    if (changed) store.set(NAMES_KEY, names);
    return changed;
  }

  const nameOf = {
    cfc: (id) => cap(names.cfc[id]?.n) || "CFC " + id,
    tt: (id) => cap(names.terr[id]?.n) || "zone " + id,
    nameid: (id) => cap(names.npc[id]?.n) || hex(id),
  };

  /* ---------- state ---------- */
  // keys are the API's category names
  const KINDS = { cfc: "Duty", tt: "Zone", nameid: "Enemy" };
  const ZIP_MAX = 50; // /zip/{category}/{id} sends at most this many, newest first
  const st = {
    facets: null,
    counts: { cfc: new Map(), tt: new Map(), nameid: new Map() },
    filter: null, // { kind, id }
    replays: [],
    next: null,
    loading: false,
    error: "",
    sugg: [],
    active: -1,
    open: new Set(), // replay ids with the enemy list expanded
  };

  function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    for (const kind of Object.keys(KINDS)) {
      const v = p.get(kind);
      if (v && /^\d+$/.test(v)) return { kind, id: +v };
    }
    return null;
  }
  function writeHash() {
    const h = st.filter ? `${st.filter.kind}=${st.filter.id}` : "";
    history.replaceState(null, "", location.pathname + location.search + (h ? "#" + h : ""));
  }
  const filterLabel = () => (st.filter ? nameOf[st.filter.kind](st.filter.id) : "");

  /* ---------- skeleton ---------- */
  app.innerHTML = `
    <div class="s-head">
      <div class="s-box">
        <span class="s-icon" aria-hidden="true">⌕</span>
        <input id="sq" type="text" autocomplete="off" spellcheck="false"
          placeholder="Type a duty, zone or enemy name" aria-label="Search" role="combobox"
          aria-expanded="false" aria-controls="ssugg">
        <kbd class="s-kbd" aria-hidden="true">/</kbd>
      </div>
      <div class="s-sub" id="sstat">Loading…</div>
      <div class="s-sugg" id="ssugg" role="listbox"></div>
    </div>
    <div class="s-chips" id="schips"></div>
    <div id="sres"></div>`;
  const $q = app.querySelector("#sq");
  const $stat = app.querySelector("#sstat");
  const $sugg = app.querySelector("#ssugg");
  const $chips = app.querySelector("#schips");
  const $res = app.querySelector("#sres");

  /* ---------- suggestions ---------- */
  function score(name, terms) {
    const n = name.toLowerCase();
    let s = 0;
    for (const t of terms) {
      const i = n.indexOf(t);
      if (i < 0) return -1;
      s += i === 0 ? 3 : /[\s'(-]/.test(n[i - 1]) ? 2 : 1;
    }
    return s;
  }

  function buildSuggestions() {
    const q = $q.value.trim().toLowerCase();
    const out = [];
    if (!st.facets) return out;
    const terms = q.split(/\s+/).filter(Boolean);
    const num = /^(0x[0-9a-f]+|\d+)$/.test(q) ? Number(q) : NaN;

    // zones that are just the arena of a listed duty would be noise next to the duty
    const dutyZones = new Set();
    for (const id of st.counts.cfc.keys()) if (names.cfc[id]?.z) dutyZones.add(names.cfc[id].z);

    for (const kind of Object.keys(KINDS)) {
      const hits = [];
      for (const [id, count] of st.counts[kind]) {
        if (kind === "tt" && dutyZones.has(id) && id !== num) continue;
        const name = nameOf[kind](id);
        let s;
        if (!terms.length) s = 0;
        else if (id === num) s = 100;
        else s = score(name, terms);
        if (s < 0) continue;
        if (kind === "nameid" && !terms.length) continue; // search only, not browsed
        if (kind === "nameid" && !names.npc[id]?.n && id !== num) continue; // nameless
        hits.push({ kind, id, count, name, s, sub: kind === "cfc" ? names.cfc[id]?.t || "" : "" });
      }
      hits.sort((a, b) => b.s - a.s || b.count - a.count || a.name.localeCompare(b.name) || a.id - b.id);
      out.push(...hits.slice(0, terms.length ? 8 : 60));
    }
    return out;
  }

  function renderSuggestions() {
    st.sugg = buildSuggestions();
    const show = document.activeElement === $q || !st.filter;
    if (!show || !st.sugg.length) {
      $sugg.innerHTML = st.facets && $q.value.trim() && show ? `<div class="s-none">Nothing matches “${esc($q.value.trim())}”.</div>` : "";
      $q.setAttribute("aria-expanded", "false");
      return;
    }
    if (st.active >= st.sugg.length) st.active = st.sugg.length - 1;
    let html = "";
    let last = "";
    st.sugg.forEach((h, i) => {
      if (h.kind !== last) {
        html += `<div class="s-group">${KINDS[h.kind]}${h.kind === "cfc" && !$q.value.trim() ? " with replays" : ""}</div>`;
        last = h.kind;
      }
      html += `<div class="s-opt${i === st.active ? " on" : ""}" role="option" data-i="${i}" aria-selected="${i === st.active}">
        <span class="s-name">${esc(h.name)}</span>
        ${h.sub ? `<span class="s-tag">${esc(h.sub)}</span>` : ""}
        <span class="s-id">${h.kind === "nameid" ? hex(h.id) : h.id}</span>
        <span class="s-count">${fmt(h.count)}</span>
      </div>`;
    });
    $sugg.innerHTML = html;
    $q.setAttribute("aria-expanded", "true");
  }

  $sugg.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the box
  $sugg.addEventListener("click", (e) => {
    const o = e.target.closest(".s-opt");
    if (o) pick(st.sugg[+o.dataset.i]);
  });

  function pick(h) {
    if (!h) return;
    st.filter = { kind: h.kind, id: h.id };
    $q.value = "";
    st.active = -1;
    $q.blur();
    refresh();
  }

  $q.addEventListener("input", () => {
    st.active = $q.value.trim() ? 0 : -1;
    renderSuggestions();
  });
  $q.addEventListener("focus", renderSuggestions);
  $q.addEventListener("blur", () => setTimeout(renderSuggestions, 0));
  $q.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = st.sugg.length;
      if (!n) return;
      st.active = (st.active + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
      renderSuggestions();
      $sugg.querySelector(".s-opt.on")?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(st.sugg[st.active < 0 ? 0 : st.active]);
    } else if (e.key === "Escape") {
      if ($q.value) {
        $q.value = "";
        renderSuggestions();
      } else $q.blur();
    } else if (e.key === "Backspace" && !$q.value && st.filter) {
      st.filter = null;
      refresh();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.target.closest?.("input,textarea,[contenteditable]")) return;
    if (e.key === "/" && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      $q.focus();
    }
  });

  /* ---------- chip ---------- */
  function renderChips() {
    const f = st.filter;
    $chips.innerHTML = f
      ? `<span class="s-chip"><span class="s-chip-k">${KINDS[f.kind]}</span>${esc(filterLabel())}
          <button type="button" class="s-x" aria-label="Remove ${esc(filterLabel())}">×</button></span>`
      : "";
  }
  $chips.addEventListener("click", (e) => {
    if (e.target.closest(".s-x")) {
      st.filter = null;
      refresh();
    }
  });

  /* ---------- results ---------- */
  async function load(more) {
    if (!st.filter) {
      st.replays = [];
      st.next = null;
      renderResults();
      return;
    }
    const p = new URLSearchParams();
    if (more && st.next != null) p.set("before", st.next);
    st.loading = true;
    st.error = "";
    renderResults();
    try {
      const j = await getJSON(`/api/replays/${st.filter.kind}/${st.filter.id}?${p}`);
      st.replays = more ? st.replays.concat(j.replays) : j.replays;
      st.next = j.next ?? null;
      // names for what's on screen
      const need = { cfc: new Set(), terr: new Set(), npc: new Set() };
      for (const r of j.replays) {
        r.cfcs.forEach((x) => need.cfc.add(x));
        r.territories.forEach((x) => need.terr.add(x));
        r.nameids.forEach((x) => need.npc.add(x));
      }
      st.loading = false;
      renderResults();
      const got = await Promise.all([lookup("cfc", [...need.cfc]), lookup("terr", [...need.terr]), lookup("npc", [...need.npc])]);
      if (got.some(Boolean)) renderAll();
    } catch (e) {
      st.loading = false;
      st.error = String(e.message || e);
      renderResults();
    }
  }

  function placeOf(r) {
    if (r.cfcs.length) return r.cfcs.map(nameOf.cfc).join(", ");
    if (r.territories.length) return r.territories.map(nameOf.tt).join(", ");
    return "unknown";
  }

  function enemiesOf(r) {
    const seen = new Map();
    for (const id of r.nameids) {
      const n = names.npc[id]?.n;
      if (!n) continue;
      const key = n.toLowerCase();
      if (!seen.has(key)) seen.set(key, { id, n: cap(n) });
    }
    // proper names (capitalised in the game data) first: bosses usually, adds are lowercase
    return [...seen.values()].sort((a, b) => {
      const pa = names.npc[a.id].n[0] === a.n[0] ? 0 : 1;
      const pb = names.npc[b.id].n[0] === b.n[0] ? 0 : 1;
      return pa - pb || a.n.localeCompare(b.n);
    });
  }

  function renderResults() {
    const f = st.filter;
    if (!f) {
      $res.innerHTML = "";
      return;
    }
    const total = st.counts[f.kind].get(f.id) ?? null;
    const zipHref = `/zip/${f.kind}/${f.id}?count=${ZIP_MAX}`;
    const capped = total != null && total > ZIP_MAX;

    let html = `<div class="s-rhead">
      <div class="s-rtitle"><b>${esc(filterLabel())}</b>
        <span class="s-dim">${total != null ? fmt(total) + " replay" + (total === 1 ? "" : "s") : fmt(st.replays.length) + (st.next != null ? "+" : "") + " replays"}</span></div>
      <a class="vb-btn primary" href="${zipHref}" ${st.replays.length ? "" : 'aria-disabled="true"'} download>⬇ ${capped ? "Download newest " + ZIP_MAX : "Download all"}</a>
    </div>`;

    if (st.error) html += `<div class="s-err">Search failed: ${esc(st.error)}</div>`;

    if (st.replays.length) {
      html += `<div class="s-table" role="table">
        <div class="s-row s-th" role="row">
          <span>#</span><span>Job</span><span>Duty / zone</span><span>Enemies</span><span></span>
        </div>`;
      for (const r of st.replays) {
        const en = enemiesOf(r);
        const open = st.open.has(r.id);
        const shown = open ? en : en.slice(0, 8);
        const file = (r.job && r.level != null ? r.job + r.level + "_" : "") + r.uuid + ".log";
        html += `<div class="s-row" role="row">
          <span class="s-num">${r.id}</span>
          <span class="s-job">${r.job ? `${esc(r.job)} ${r.level ?? ""}` : `<span class="s-dim">?</span>`}</span>
          <span class="s-place">${esc(placeOf(r))}</span>
          <span class="s-en">${shown
            .map((x) => `<button type="button" class="s-enemy" data-n="${x.id}" aria-label="Filter by ${esc(x.n)}">${esc(x.n)}</button>`)
            .join("")}${en.length > 8 ? `<button type="button" class="s-more" data-open="${r.id}">${open ? "less" : "+" + (en.length - 8) + " more"}</button>` : ""}${
              !en.length ? `<span class="s-dim">${r.nameids.length ? "names loading…" : "none"}</span>` : ""
            }</span>
          <a class="vb-btn s-dl" href="/raw/${encodeURIComponent(r.uuid)}" download="${esc(file)}" aria-label="Download ${esc(file)}">⬇ log</a>
        </div>`;
      }
      html += `</div>`;
    } else if (!st.loading && !st.error) {
      html += `<div class="s-none">No replays match.</div>`;
    }
    if (st.loading) html += `<div class="s-dim s-loading">Loading…</div>`;
    else if (st.next != null) html += `<div class="s-morebar"><button type="button" class="vb-btn" id="smore">Load more</button></div>`;
    $res.innerHTML = html;
  }

  $res.addEventListener("click", (e) => {
    const en = e.target.closest(".s-enemy");
    if (en) {
      st.filter = { kind: "nameid", id: +en.dataset.n };
      refresh();
      return;
    }
    const more = e.target.closest(".s-more");
    if (more) {
      const id = +more.dataset.open;
      st.open.has(id) ? st.open.delete(id) : st.open.add(id);
      renderResults();
      return;
    }
    if (e.target.closest("#smore")) load(true);
  });

  /* ---------- glue ---------- */
  function renderStat() {
    if (!st.facets) return;
    const f = st.facets;
    $stat.textContent = `${fmt(f.total)} replays indexed · ${fmt(f.cfcs.length)} duties · ${fmt(f.nameids.length)} enemy names`;
  }
  function renderAll() {
    renderChips();
    renderSuggestions();
    renderResults();
  }
  function refresh() {
    writeHash();
    st.open.clear();
    renderAll();
    load(false);
  }

  window.addEventListener("hashchange", () => {
    st.filter = readHash();
    refresh();
  });

  (async () => {
    st.filter = readHash();
    renderAll();
    if (st.filter) load(false);
    try {
      const f = await getJSON("/api/facets");
      st.facets = f;
      for (const [k, list] of [["cfc", f.cfcs], ["tt", f.territories], ["nameid", f.nameids]])
        st.counts[k] = new Map(list.map((c) => [c.id, c.count]));
      renderStat();
      renderAll();
      const todo = [
        lookup("cfc", f.cfcs.map((c) => c.id)),
        lookup("terr", f.territories.map((c) => c.id)),
        lookup("npc", f.nameids.map((c) => c.id)),
      ];
      if (todo.length) $stat.textContent += " · looking up names…";
      await Promise.all(todo);
      renderStat();
      renderAll();
    } catch (e) {
      $stat.textContent = "Couldn't load the index: " + (e.message || e);
    }
  })();
})();
