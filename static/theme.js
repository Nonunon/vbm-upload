/* Light/dark toggle. The choice is saved per browser; "auto" follows the system.
 * The inline script in <head> applies a saved choice before first paint. */
(() => {
  const KEY = "vbm.theme";
  const root = document.documentElement;
  const modes = ["auto", "dark", "light"];
  const label = { auto: "◐ auto", dark: "☾ dark", light: "☀ light" };

  const read = () => {
    try {
      const t = localStorage.getItem(KEY);
      return modes.includes(t) ? t : "auto";
    } catch {
      return "auto";
    }
  };

  const apply = (mode) => {
    if (mode === "auto") delete root.dataset.theme;
    else root.dataset.theme = mode;
    try {
      if (mode === "auto") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, mode);
    } catch {}
  };

  const slot = document.querySelector("nav.top") || document.querySelector("h1");
  if (!slot || slot.querySelector(".vb-theme")) return;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "vb-btn vb-theme";
  const show = (mode) => {
    btn.textContent = label[mode];
    btn.setAttribute("aria-label", "Theme: " + mode + ", click to change");
  };
  show(read());
  btn.addEventListener("click", () => {
    const next = modes[(modes.indexOf(read()) + 1) % modes.length];
    apply(next);
    show(next);
  });
  slot.appendChild(btn);

  // another tab changed it
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    const m = read();
    if (m === "auto") delete root.dataset.theme;
    else root.dataset.theme = m;
    show(m);
  });
})();
