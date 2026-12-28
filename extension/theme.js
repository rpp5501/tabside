// Applies the color theme chosen in Settings. A plain script in <head>, so the page never shows the default colors first:
// localStorage holds a copy that can be read before the first draw; chrome.storage.sync holds the setting itself.
(() => {
  const THEMES = ["vscode", "neon", "nord", "cyberpunk"]; // colors in theme.css
  const apply = (name) => {
    if (THEMES.includes(name)) document.documentElement.dataset.theme = name;
    else delete document.documentElement.dataset.theme;
  };
  const store = (name) => {
    apply(name);
    try { localStorage.setItem("theme", name); } catch { /* only costs a flash of the default colors */ }
  };
  try { apply(localStorage.getItem("theme")); } catch { /* same */ }
  globalThis.chrome?.storage?.sync?.get({ theme: "default" }).then((s) => store(s.theme), () => {});
  globalThis.chrome?.storage?.onChanged?.addListener((changes, area) => {
    if (area === "sync" && changes.theme) store(changes.theme.newValue ?? "default");
  });
})();
