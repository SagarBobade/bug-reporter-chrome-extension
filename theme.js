// theme.js — applies the colour theme chosen in Settings.
//
// Loaded in <head> on every extension page, before anything is drawn. Settings
// live in chrome.storage, which answers too late to avoid a flash of the wrong
// colours, so the choice is mirrored in localStorage (shared by these pages).
// The colours themselves are in themes.css.

const BugReporterTheme = (() => {
  const THEMES = [
    { id: "midnight", name: "Midnight", hint: "Dark indigo, the default" },
    { id: "paper", name: "Paper", hint: "Clean white and blue" },
    { id: "blueprint", name: "Blueprint", hint: "White lines on drafting blue" },
    { id: "terminal", name: "Terminal", hint: "Green on black" },
    { id: "poster", name: "Poster", hint: "Black outlines, loud red" },
    { id: "ember", name: "Ember", hint: "Warm charcoal and orange" }
  ];
  const MIRROR_KEY = "bugReporterTheme";
  const valid = (id) => (THEMES.some((t) => t.id === id) ? id : "midnight");

  // Shows a theme on this page only.
  function show(id) {
    document.documentElement.dataset.theme = valid(id);
  }

  function use(id) {
    show(id);
    try { localStorage.setItem(MIRROR_KEY, valid(id)); } catch (e) { /* only costs a flash next time */ }
  }

  try { show(localStorage.getItem(MIRROR_KEY)); } catch (e) { show("midnight"); }
  chrome.storage.local.get("bugReporterSettings", (r) => use(r?.bugReporterSettings?.theme));
  chrome.storage.onChanged.addListener((changes, area) => {
    const c = area === "local" && changes.bugReporterSettings;
    // Only when the theme itself changed: Settings may be previewing another one.
    if (c && c.newValue?.theme !== c.oldValue?.theme) use(c.newValue?.theme);
  });

  return { THEMES, valid, show };
})();
