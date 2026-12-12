/* View switch: Classic | Fancy | Potato, saved per browser.
 * Classic is the plain server page at / (the default, needs no JS).
 * Fancy is the search page at /search; the inline BOOT script in <head> sends a Fancy browser
 * from / to /search before first paint.
 * Potato is Classic with raw ids: static/inline.js skips its XIVAPI name lookups. */
(() => {
  const KEY = "vbm.quality";
  const read = () => {
    try {
      const q = localStorage.getItem(KEY);
      return q === "fancy" || q === "potato" ? q : "classic";
    } catch {
      return "classic";
    }
  };
  const set = (mode) => {
    try {
      if (mode === "classic") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, mode);
    } catch {}
  };

  const onSearch = location.pathname === "/search";
  // what this page is showing right now
  const current = onSearch ? "fancy" : read() === "potato" ? "potato" : "classic";

  const slot = document.querySelector("nav.top") || document.querySelector("h1");
  if (!slot || slot.querySelector(".vb-quality")) return;

  const wrap = document.createElement("span");
  wrap.className = "vb-quality";
  wrap.setAttribute("role", "group");
  wrap.setAttribute("aria-label", "View");

  for (const [mode, text] of [
    ["classic", "Classic"],
    ["fancy", "Fancy"],
    ["potato", "Potato"],
  ]) {
    const on = mode === current;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "vb-quality-opt" + (on ? " on" : "");
    b.textContent = text;
    b.setAttribute("aria-pressed", String(on));
    b.addEventListener("click", () => {
      set(mode);
      if (on) return;
      if (mode === "fancy") location.href = "/search";
      else if (onSearch) location.href = "/";
      else location.reload(); // Classic <-> Potato on a server page: redraw with or without names
    });
    wrap.appendChild(b);
  }

  slot.appendChild(wrap);
})();
