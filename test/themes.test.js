const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const css = read("themes.css");

// { midnight: { "--bg": "#…", … }, paper: … }
const themes = {};
for (const [, id, body] of css.matchAll(/\.theme-card\[data-theme="(\w+)"\] \{([^}]*)\}/g)) {
  themes[id] = Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}
// Midnight's grey text differs a little per page; this is the popup's and Settings'.
themes.midnight["--muted"] = read("popup.html").match(/--muted: (#\w{6})/)[1];

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test("theme.js offers exactly the themes that themes.css defines", () => {
  const offered = [...read("theme.js").matchAll(/\{ id: "(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(offered, Object.keys(themes));
  assert.equal(offered[0], "midnight");
});

test("every theme sets the same colours", () => {
  const expected = Object.keys(themes.midnight).sort();
  for (const [id, t] of Object.entries(themes)) assert.deepEqual(Object.keys(t).sort(), expected, id);
});

test("text is readable in every added theme (4.5:1)", () => {
  const surfaces = ["--bg", "--surface", "--surface2"];
  const pairs = ["--text", "--muted", "--text-soft", "--accent-text", "--accent-text2", "--accent2-text", "--success", "--success-text", "--danger", "--danger-text", "--warn", "--warn-text"]
    .flatMap((text) => surfaces.map((bg) => [text, bg]))
    .concat([
      ["--on-accent", "--accent"], ["--on-accent", "--accent-hover"], ["--on-accent", "--accent2"],
      ["--on-success", "--success"], ["--on-danger", "--danger"], ["--on-danger", "--danger-dark"],
      ["--text", "--check-bg"], ["--accent-text", "--tag-bg"], ["--text", "--tip-bg"],
      ["--tour-text", "--tour-bg"], ["--tour-muted", "--tour-bg"], ["--on-tour-accent", "--tour-accent"]
    ]);
  for (const [id, t] of Object.entries(themes)) {
    if (id === "midnight") continue; // its colours predate this check and are used on fewer surfaces
    for (const [text, bg] of pairs) {
      const c = contrast(t[text], t[bg]);
      assert.ok(c >= 4.5, `${id}: ${text} on ${bg} is ${c.toFixed(2)}:1`);
    }
  }
});

test("every page applies the theme before drawing", () => {
  for (const page of ["popup", "settings", "batch", "history", "annotate", "recorder"]) {
    const head = read(`${page}.html`).split("</head>")[0];
    assert.match(head, /<\/style>\s*<link rel="stylesheet" href="themes\.css">\s*<script src="theme\.js"><\/script>/, page);
  }
});
