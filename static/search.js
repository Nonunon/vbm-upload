/* Replay search for /search (the "Fancy" view).
 * Data comes from /api/facets and /api/replays; names come from XIVAPI and are cached
 * in localStorage (game data doesn't change under an id, so the cache never expires;
 * bump NAMES_KEY to throw it away). */
(() => {
  const app = document.getElementById("app");
  if (!app) return;

  /* ---------- small helpers ---------- */
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const hex = (n) => "0x" + (n >>> 0).toString(16).toUpperCase();
  // ids match JOBS in src/v2/search.rs (ClassJob rows)
  const JOBS = ("ADV GLA PGL MRD LNC ARC CNJ THM CRP BSM ARM GSM LTW WVR ALC CUL MIN BTN FSH PLD MNK WAR DRG BRD " +
    "WHM BLM ACN SMN SCH ROG NIN MCH DRK AST SAM RDM BLU GNB DNC RPR SGE VPR PCT BST").split(" ");
  const JOB_IDS = Object.fromEntries(JOBS.map((j, i) => [j, i]));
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
    territory: (id) => cap(names.terr[id]?.n) || "zone " + id,
    nameid: (id) => cap(names.npc[id]?.n) || hex(id),
    class: (id) => JOBS[id] || "class " + id,
  };

  // every enemy id in the index that shares this id's name
  function sameName(id) {
    const n = names.npc[id]?.n?.toLowerCase();
    if (!n) return [id];
    const ids = [...st.counts.nameid.keys()].filter((x) => names.npc[x]?.n?.toLowerCase() === n);
    return ids.length ? ids : [id];
  }

  /* ---------- state ---------- */
  // filter values are comma lists of ids ("6409,6410": one enemy name can have several ids)
  const KINDS = { cfc: "Duty", territory: "Zone", class: "Job", nameid: "Enemy" };
  const first = (v) => +String(v).split(",")[0];
  const st = {
    facets: null,
    counts: { cfc: new Map(), territory: new Map(), nameid: new Map(), class: new Map() },
    filters: {}, // kind -> id
    replays: [],
    next: null,
    loading: false,
    error: "",
    sel: new Set(),
    lastIdx: -1,
    sugg: [],
    active: -1,
    open: new Set(), // replay ids with the enemy list expanded
  };

  function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    const f = {};
    for (const k of Object.keys(KINDS)) {
      const v = p.get(k);
      if (v && /^\d+(,\d+)*$/.test(v)) f[k] = v;
    }
    return f;
  }
  function writeHash() {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(st.filters)) p.set(k, v);
    const h = p.toString();
    history.replaceState(null, "", location.pathname + location.search + (h ? "#" + h : ""));
  }
  function filterQuery() {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(st.filters)) p.set(k, v);
    return p;
  }
  function filterLabel() {
    return Object.entries(st.filters)
      .map(([k, v]) => nameOf[k](first(v)))
      .join(" + ");
  }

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
    <div id="sres"></div>
    <div class="s-tray" id="stray" hidden></div>`;
  const $q = app.querySelector("#sq");
  const $stat = app.querySelector("#sstat");
  const $sugg = app.querySelector("#ssugg");
  const $chips = app.querySelector("#schips");
  const $res = app.querySelector("#sres");
  const $tray = app.querySelector("#stray");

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
        if (kind === "territory" && dutyZones.has(id) && id !== num) continue;
        const name = nameOf[kind](id);
        let s;
        if (!terms.length) s = 0;
        else if (id === num) s = 100;
        else s = score(name, terms);
        if (s < 0) continue;
        if ((kind === "nameid" || kind === "class") && !terms.length) continue; // search only, not browsed
        if (kind === "nameid" && !names.npc[id]?.n && id !== num) continue; // nameless
        hits.push({ kind, id, ids: [id], count, name, s, sub: kind === "cfc" ? names.cfc[id]?.t || "" : "" });
      }
      if (kind === "nameid") {
        // one enemy name often has several ids (phases, variants), offer it once
        const byName = new Map();
        for (const h of hits) {
          const k = h.name.toLowerCase();
          const g = byName.get(k);
          if (!g) byName.set(k, h);
          else {
            g.ids.push(h.id);
            g.count = Math.max(g.count, h.count); // replays can share ids, so a sum would overcount
          }
        }
        hits.length = 0;
        hits.push(...byName.values());
      }
      hits.sort((a, b) => b.s - a.s || b.count - a.count || a.name.localeCompare(b.name));
      out.push(...hits.slice(0, terms.length ? 8 : 60));
    }
    return out;
  }

  function renderSuggestions() {
    st.sugg = buildSuggestions();
    const show = document.activeElement === $q || !Object.keys(st.filters).length;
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
        <span class="s-id">${h.kind === "nameid" ? hex(h.id) : h.id}${h.ids.length > 1 ? " +" + (h.ids.length - 1) : ""}</span>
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
    // a duty and a zone mean the same thing, keep only one of them
    if (h.kind === "cfc") delete st.filters.territory;
    if (h.kind === "territory") delete st.filters.cfc;
    st.filters[h.kind] = h.ids.join(",");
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
    } else if (e.key === "Backspace" && !$q.value) {
      const keys = Object.keys(st.filters);
      if (keys.length) {
        delete st.filters[keys[keys.length - 1]];
        refresh();
      }
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.target.closest?.("input,textarea,[contenteditable]")) return;
    if (e.key === "/" && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      $q.focus();
    } else if (e.key === "Escape" && st.sel.size) {
      st.sel.clear();
      renderResults();
    }
  });

  /* ---------- chips ---------- */
  function renderChips() {
    const ents = Object.entries(st.filters);
    $chips.innerHTML = ents
      .map(
        ([k, v]) => `<span class="s-chip"><span class="s-chip-k">${KINDS[k]}</span>${esc(nameOf[k](first(v)))}
          <button type="button" class="s-x" data-k="${k}" aria-label="Remove ${esc(nameOf[k](first(v)))}">×</button></span>`,
      )
      .join("") + (ents.length > 1 ? `<button type="button" class="vb-btn s-clear">Clear all</button>` : "");
  }
  $chips.addEventListener("click", (e) => {
    const x = e.target.closest(".s-x");
    if (x) {
      delete st.filters[x.dataset.k];
      refresh();
    } else if (e.target.closest(".s-clear")) {
      st.filters = {};
      refresh();
    }
  });

  /* ---------- results ---------- */
  async function load(more) {
    if (!Object.keys(st.filters).length) {
      st.replays = [];
      st.next = null;
      renderResults();
      return;
    }
    const p = filterQuery();
    if (more && st.next != null) p.set("before", st.next);
    st.loading = true;
    st.error = "";
    renderResults();
    try {
      const j = await getJSON("/api/replays?" + p);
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
    if (r.territories.length) return r.territories.map(nameOf.territory).join(", ");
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

  const check = (on, label, extra = "") =>
    `<span class="s-check${on ? " on" : ""}" role="checkbox" tabindex="0" aria-checked="${on}" aria-label="${esc(label)}" ${extra}></span>`;

  function renderResults() {
    const has = Object.keys(st.filters).length;
    if (!has) {
      $res.innerHTML = "";
      renderTray();
      return;
    }
    const lone = Object.entries(st.filters);
    const total = lone.length === 1 && !String(lone[0][1]).includes(",") ? st.counts[lone[0][0]].get(+lone[0][1]) ?? null : null;
    const zipHref = "/api/zip?" + filterQuery() + "&name=" + encodeURIComponent(filterLabel());
    const allOn = st.replays.length > 0 && st.replays.every((r) => st.sel.has(r.id));

    let html = `<div class="s-rhead">
      <div class="s-rtitle"><b>${esc(filterLabel())}</b>
        <span class="s-dim">${total != null ? fmt(total) + " replay" + (total === 1 ? "" : "s") : fmt(st.replays.length) + (st.next != null ? "+" : "") + " replays"}</span></div>
      <a class="vb-btn primary" href="${zipHref}" ${st.replays.length ? "" : 'aria-disabled="true"'} download>⬇ Download all</a>
    </div>`;

    if (st.error) html += `<div class="s-err">Search failed: ${esc(st.error)}</div>`;

    if (st.replays.length) {
      html += `<div class="s-table" role="table">
        <div class="s-row s-th" role="row">
          ${check(allOn, "Select all loaded", 'data-all="1"')}
          <span>#</span><span>Job</span><span>Duty / zone</span><span>Enemies</span><span></span>
        </div>`;
      st.replays.forEach((r, i) => {
        const en = enemiesOf(r);
        const open = st.open.has(r.id);
        const shown = open ? en : en.slice(0, 8);
        const file = (r.job && r.level != null ? r.job + r.level + "_" : "") + r.uuid + ".log";
        html += `<div class="s-row${st.sel.has(r.id) ? " sel" : ""}" role="row" data-i="${i}">
          ${check(st.sel.has(r.id), "Select replay " + r.id, `data-i="${i}"`)}
          <span class="s-num">${r.id}</span>
          <span class="s-job">${r.job ? `<button type="button" class="s-enemy" data-job="${esc(JOB_IDS[r.job] ?? "")}" aria-label="Filter by ${esc(r.job)}">${esc(r.job)} ${r.level ?? ""}</button>` : `<span class="s-dim">?</span>`}</span>
          <span class="s-place">${esc(placeOf(r))}</span>
          <span class="s-en">${shown
            .map((x) => `<button type="button" class="s-enemy" data-n="${x.id}" aria-label="Filter by ${esc(x.n)}">${esc(x.n)}</button>`)
            .join("")}${en.length > 8 ? `<button type="button" class="s-more" data-open="${r.id}">${open ? "less" : "+" + (en.length - 8) + " more"}</button>` : ""}${
              !en.length ? `<span class="s-dim">${r.nameids.length ? "names loading…" : "none"}</span>` : ""
            }</span>
          <a class="vb-btn s-dl" href="/raw/${encodeURIComponent(r.uuid)}" download="${esc(file)}" aria-label="Download ${esc(file)}">⬇ log</a>
        </div>`;
      });
      html += `</div>`;
    } else if (!st.loading && !st.error) {
      html += `<div class="s-none">No replays match.</div>`;
    }
    if (st.loading) html += `<div class="s-dim s-loading">Loading…</div>`;
    else if (st.next != null) html += `<div class="s-morebar"><button type="button" class="vb-btn" id="smore">Load more</button></div>`;
    $res.innerHTML = html;
    renderTray();
  }

  function toggle(i, shift) {
    const r = st.replays[i];
    if (!r) return;
    if (shift && st.lastIdx >= 0) {
      const on = !st.sel.has(r.id);
      const [a, b] = [Math.min(st.lastIdx, i), Math.max(st.lastIdx, i)];
      for (let k = a; k <= b; k++) on ? st.sel.add(st.replays[k].id) : st.sel.delete(st.replays[k].id);
    } else if (st.sel.has(r.id)) st.sel.delete(r.id);
    else st.sel.add(r.id);
    st.lastIdx = i;
    renderResults();
  }

  $res.addEventListener("click", (e) => {
    const c = e.target.closest(".s-check");
    if (c) {
      if (c.dataset.all) {
        const allOn = st.replays.every((r) => st.sel.has(r.id));
        for (const r of st.replays) allOn ? st.sel.delete(r.id) : st.sel.add(r.id);
        renderResults();
      } else toggle(+c.dataset.i, e.shiftKey);
      return;
    }
    const jb = e.target.closest("[data-job]");
    if (jb && jb.dataset.job !== "") {
      st.filters.class = jb.dataset.job;
      refresh();
      return;
    }
    const en = e.target.closest(".s-enemy");
    if (en) {
      st.filters.nameid = sameName(+en.dataset.n).join(",");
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
    if (e.target.closest("#smore")) {
      load(true);
      return;
    }
    // click on empty row space selects, like a file manager
    const row = e.target.closest(".s-row[data-i]");
    if (row && !e.target.closest("a,button")) toggle(+row.dataset.i, e.shiftKey);
  });
  $res.addEventListener("keydown", (e) => {
    const c = e.target.closest(".s-check");
    if (c && (e.key === " " || e.key === "Enter")) {
      e.preventDefault();
      c.click();
    }
  });
  // shift-click shouldn't paint a text selection across rows
  $res.addEventListener("mousedown", (e) => {
    if (e.shiftKey && e.target.closest(".s-row")) e.preventDefault();
  });

  function renderTray() {
    if (!st.sel.size) {
      $tray.hidden = true;
      $tray.innerHTML = "";
      return;
    }
    const ids = [...st.sel].sort((a, b) => a - b);
    const href = "/api/zip?ids=" + ids.join(",") + "&name=" + encodeURIComponent((filterLabel() || "replays") + " selection");
    $tray.hidden = false;
    $tray.innerHTML = `<span><b>${fmt(ids.length)}</b> selected</span>
      <a class="vb-btn primary" href="${href}" download>⬇ Download selected</a>
      <button type="button" class="vb-btn" id="sclr">Clear</button>`;
  }
  $tray.addEventListener("click", (e) => {
    if (e.target.closest("#sclr")) {
      st.sel.clear();
      renderResults();
    }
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
    st.sel.clear();
    st.lastIdx = -1;
    st.open.clear();
    renderAll();
    load(false);
  }

  window.addEventListener("hashchange", () => {
    st.filters = readHash();
    refresh();
  });

  (async () => {
    st.filters = readHash();
    renderAll();
    if (Object.keys(st.filters).length) load(false);
    try {
      const f = await getJSON("/api/facets");
      st.facets = f;
      for (const [k, list] of [["cfc", f.cfcs], ["territory", f.territories], ["nameid", f.nameids], ["class", f.classes || []]])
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
