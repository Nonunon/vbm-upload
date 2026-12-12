/* Quality switch: Classic is the plain server page at /, Fancy is the search page at /search.
 * The choice is saved per browser. The inline BOOT script in <head> sends a Fancy browser
 * from / to /search before first paint, so Classic stays the default and needs no JS. */
(() => {
  const KEY = "vbm.quality";
  const fancy = location.pathname === "/search";

  const slot = document.querySelector("nav.top") || document.querySelector("h1");
  if (!slot || slot.querySelector(".vb-quality")) return;

  const set = (mode) => {
    try {
      if (mode === "fancy") localStorage.setItem(KEY, "fancy");
      else localStorage.removeItem(KEY);
    } catch {}
  };

  const wrap = document.createElement("span");
  wrap.className = "vb-quality";
  wrap.setAttribute("role", "group");
  wrap.setAttribute("aria-label", "Quality");

  const label = document.createElement("span");
  label.className = "vb-quality-label";
  label.textContent = "Quality";
  wrap.appendChild(label);

  for (const [mode, text, href] of [
    ["classic", "Classic", "/"],
    ["fancy", "Fancy", "/search"],
  ]) {
    const on = (mode === "fancy") === fancy;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "vb-quality-opt" + (on ? " on" : "");
    b.textContent = text;
    b.setAttribute("aria-pressed", String(on));
    b.addEventListener("click", () => {
      set(mode);
      if (!on) location.href = href;
    });
    wrap.appendChild(b);
  }

  slot.appendChild(wrap);
})();
