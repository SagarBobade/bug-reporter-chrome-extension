// Security guards: who may message the service worker, where HTML is written into
// pages, what the manifest exposes, and the vendored code's checksums.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { loadBackground, jsonResponse } = require("./helpers/load-background");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const SETTINGS = { bugReporterSettings: { aiProvider: "anthropic", anthropicApiKey: "k" } };
const WEB_PAGE = { id: "test", url: "https://evil.example/page", tab: { id: 7 } };

test("a website's content script can't use the key, history or settings", async () => {
  let calls = 0;
  const bg = loadBackground({ storage: SETTINGS, fetch: async () => { calls++; return jsonResponse(200, {}); } });
  for (const type of ["GENERATE_TICKET", "TEST_API_KEY", "CHECK_API_KEY", "IMPROVE_TICKET", "REFINE_NOTE",
    "SPLIT_ISSUES", "GENERATE_BATCH_TICKET", "CLEAR_HISTORY", "HISTORY_SET_TICKET", "GET_USAGE_STATS", "CAPTURE_SCREENSHOT"]) {
    assert.equal(await bg.send({ type, provider: "anthropic", key: "k", payload: { audioNote: "x", screenshots: [] } }, WEB_PAGE), undefined, type);
  }
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls, 0);
});

test("messages from another extension are ignored", async () => {
  const bg = loadBackground({ storage: SETTINGS });
  assert.equal(await bg.send({ type: "CHECK_API_KEY" }, { id: "other", url: "chrome-extension://other/x.html" }), undefined);
  assert.equal(await bg.send({ type: "CHECK_API_KEY" }, { id: "test", url: "chrome-extension://other/x.html" }), undefined);
});

test("content scripts can still report the mic transcript, and pages still work", async () => {
  const bg = loadBackground({ storage: SETTINGS });
  await bg.send({ type: "MIC_TRANSCRIPT", text: "said on the page" }, WEB_PAGE);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(bg.store.bugReporterSession?.note, "said on the page");
  assert.ok(await bg.send({ type: "CHECK_API_KEY" }, { id: "test", url: "chrome-extension://test/batch.html", tab: { id: 3 } }));
});

test("the manifest exposes nothing to websites and allows no remote code", () => {
  const m = JSON.parse(read("manifest.json"));
  assert.equal(m.web_accessible_resources, undefined, "websites could detect the extension through these");
  assert.equal(m.externally_connectable, undefined, "websites could message the extension");
  assert.match(m.content_security_policy.extension_pages, /script-src 'self';/);
  assert.doesNotMatch(m.content_security_policy.extension_pages, /unsafe-eval|https?:/);
});

const OWN_JS = fs.readdirSync(ROOT).filter((f) => f.endsWith(".js"))
  .concat(fs.readdirSync(path.join(ROOT, "lib")).filter((f) => f.endsWith(".js") && !f.startsWith("gif")).map((f) => `lib/${f}`));

test("no eval and no scripts from the network", () => {
  for (const f of OWN_JS) assert.doesNotMatch(read(f), /\beval\(|new Function\(|setTimeout\(\s*["'`]|setInterval\(\s*["'`]/, f);
  for (const f of fs.readdirSync(ROOT).filter((x) => x.endsWith(".html"))) {
    assert.doesNotMatch(read(f), /<script[^>]+src=["']?(https?:)?\/\//, f);
  }
});

// Each place that writes HTML was checked: it only inserts fixed markup, icon SVGs,
// numbers, or text that was escaped first. Anything new must be reviewed and added
// here, or (better) use textContent / replaceChildren instead.
const REVIEWED_HTML_SINKS = `
annotate.js|btn.innerHTML = TOOL_ICONS[btn.dataset.tool];
annotate.js|btn.innerHTML = icon;
annotate.js|document.getElementById("btn-clear").innerHTML = icons.trash;
batch.js|view.innerHTML = icons.eye;
batch.js|body.innerHTML = TicketUtils.markdownToHtml(issue.ticket);
batch.js|$("btn-pool-copy-all").innerHTML = \`\${icons.copy}<span>Copy all</span>\`;
gif-recording-controls.js|chip.innerHTML = \`
history.js|ticket.innerHTML = TicketUtils.markdownToHtml(e.ticket); // escapes all ticket text
icons.js|wrapper.innerHTML = getIcon(name);
popup.js|span.innerHTML = html;
popup.js|btnRefineNote.innerHTML = mode === "refined" ? icons.undo : mode === "original" ? icons.redo : icons.sparkles;
popup.js|tokenUsageEl.innerHTML = rows.join("");
popup.js|play.innerHTML = icons.play;
popup.js|download.innerHTML = icons.download;
popup.js|btnCapture.innerHTML = \`<span>📸</span> Capture current screen <span class="shortcut">click</span>\`;
popup.js|btnAnnotate.innerHTML = \`<span>✏️</span> Capture & Annotate <span class="shortcut">crop/mark</span>\`;
popup.js|btnGenerate.innerHTML = \`<span>✨</span> Generate Ticket\`;
popup.js|btnGenerate.innerHTML = \`<span>📝</span> Add media or description first\`;
popup.js|if (!on) ticketView.innerHTML = TicketUtils.markdownToHtml(resultTextarea.value); // escapes its input
popup.js|editBtn.innerHTML = "✏️";
popup.js|viewBtn.innerHTML = icons.eye;
popup.js|$(id).innerHTML = \`\${icons.copy}<span>Copy all</span>\`;
popup.js|setTimeout(() => { btnCopy.innerHTML = "⎘ Copy"; btnCopy.classList.remove("copied"); }, 2000);
popup.js|btnGenerate.innerHTML = on ? \`<span>⏳</span> Generating…\` : \`<span>✨</span> Generate Ticket\`;
popup.js|btnImprove.innerHTML = on ? '<span aria-hidden="true">■</span>' : "<span>↑</span>";
recorder.js|btnSave.innerHTML = "<span>⏳</span> Saving...";
recorder.js|btnSave.innerHTML = "<span>⏳</span> Creating trimmed video...";
recorder.js|btnDownload.innerHTML = "<span>⏳</span> Preparing...";
recorder.js|btnDownload.innerHTML = "<span>⏳</span> Creating trimmed video...";
recorder.js|btnDownload.innerHTML = "<span>⬇</span> Download";
recorder.js|trimSection.innerHTML = \`
recording-controls.js|chip.innerHTML = \`
settings.js|btn.innerHTML = visible ? icons.eyeOff : icons.eye;
settings.js|card.innerHTML = \`<span class="theme-sample" aria-hidden="true"><b>Aa</b><i></i><u></u></span>
settings.js|div.innerHTML = \`
toast.js|toast.innerHTML = \`
tour.js|root.innerHTML = \`
lib/dom-utils.js|if (icon) icon.outerHTML = icons.check;
lib/dom-utils.js|setTimeout(() => { btn.innerHTML = idle; btn.classList.remove("copied"); }, 1500);
lib/dom-utils.js|btn.innerHTML = icons.copy;
`.trim().split("\n");

test("HTML is only written where it was reviewed", () => {
  const found = [];
  for (const f of OWN_JS) {
    for (const line of read(f).split("\n")) {
      const t = line.trim();
      if (t.startsWith("//")) continue;
      if (/\.(innerHTML|outerHTML)\s*=(?!=)|insertAdjacentHTML\(|document\.write\(/.test(t) && !/innerHTML\s*=\s*(""|'')\s*;/.test(t)) found.push(`${f}|${t}`);
    }
  }
  const unreviewed = found.filter((x) => !REVIEWED_HTML_SINKS.includes(x));
  assert.deepEqual(unreviewed, [], "New HTML writes: use textContent, or review them and add them to REVIEWED_HTML_SINKS");
  const gone = REVIEWED_HTML_SINKS.filter((x) => !found.includes(x));
  assert.deepEqual(gone, [], "Remove these from REVIEWED_HTML_SINKS");
});

test("vendored files match the checksums in lib/VENDORED.md", () => {
  const rows = [...read("lib/VENDORED.md").matchAll(/^\| (lib\/\S+) \|.*\| ([0-9a-f]{64}) \|$/gm)];
  assert.ok(rows.length >= 2);
  for (const [, file, sum] of rows) {
    assert.equal(crypto.createHash("sha256").update(fs.readFileSync(path.join(ROOT, file))).digest("hex"), sum, file);
  }
});
