// Guards the promises made in Settings → "Your key stays on this device".
// If one of these fails, either fix the code or update the disclaimer (and the
// README's Privacy section) so they stay literally true.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const U = require("../lib/ticket-utils.js");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

// Every script that ships in the extension, except the vendored GIF encoder.
const RUNTIME_JS = [
  ...fs.readdirSync(ROOT).filter((f) => f.endsWith(".js")),
  ...fs.readdirSync(path.join(ROOT, "lib")).filter((f) => f.endsWith(".js") && !f.startsWith("gif")).map((f) => `lib/${f}`),
];

// Hosts the disclaimer says keys may go to (one per provider).
const DISCLOSED_KEY_HOSTS = {
  gemini: "generativelanguage.googleapis.com",
  openai: "api.openai.com",
  anthropic: "api.anthropic.com",
  xai: "api.x.ai",
};

test("each provider's key goes only to its disclosed host", () => {
  for (const [provider, host] of Object.entries(DISCLOSED_KEY_HOSTS)) {
    const req = U.buildProviderRequest(provider, { model: U.DEFAULT_MODELS[provider], apiKey: "KEY", systemPrompt: "s", userPrompt: "u" });
    assert.equal(new URL(req.url).protocol, "https:", `${provider} uses HTTPS`);
    assert.equal(new URL(req.url).hostname, host, `${provider} request host`);
    assert.equal(U.providerHost(provider), host, `${provider} host shown in Settings`);
  }
  assert.deepEqual(Object.keys(DISCLOSED_KEY_HOSTS).sort(), Object.keys(U.DEFAULT_MODELS).sort(),
    "a new provider needs a disclosed host here and in the Settings note");
});

test("the key is never put in a URL (only in headers)", () => {
  for (const provider of Object.keys(DISCLOSED_KEY_HOSTS)) {
    const req = U.buildProviderRequest(provider, { model: "m", apiKey: "SECRET-KEY", systemPrompt: "s", userPrompt: "u" });
    assert.ok(!req.url.includes("SECRET-KEY"), `${provider} URL`);
    assert.ok(!JSON.stringify(req.body).includes("SECRET-KEY"), `${provider} body`);
    assert.ok(Object.values(req.headers).some((v) => String(v).includes("SECRET-KEY")), `${provider} header`);
  }
});

test("no network calls besides the known ones", () => {
  // The only places allowed to make requests. Adding one means reviewing the
  // privacy note first, then adding it here.
  const ALLOWED_FETCHES = [
    "background.js: fetch(url",         // bundled setting-data.json (chrome.runtime.getURL)
    "background.js: fetch(req.url",     // provider request (buildProviderRequest)
    "background.js: fetch(req.url",     // API key test (buildProviderRequest)
    "lib/dom-utils.js: fetch(png",      // local data: URL → Blob
    "popup.js: fetch(blobUrl",          // local blob: URL (GIF frames)
    "popup.js: fetch(`data:${type",     // local data: URL → Blob (video)
  ];
  const found = [];
  for (const f of RUNTIME_JS) {
    const src = read(f);
    for (const m of src.matchAll(/\bfetch\(\s*([^\s,)]{1,12})/g)) found.push(`${f}: fetch(${m[1]}`);
    for (const api of ["XMLHttpRequest", "sendBeacon", "new WebSocket", "new EventSource"]) {
      assert.ok(!src.includes(api), `${f} uses ${api}`);
    }
  }
  assert.deepEqual(found.sort(), ALLOWED_FETCHES.slice().sort());
  assert.match(read("background.js"), /const url = chrome\.runtime\.getURL\('setting-data\.json'\);\s*const response = await fetch\(url\)/,
    "the bare fetch(url) only loads the bundled defaults");
});

test("keys are stored locally only — never in sync storage", () => {
  for (const f of RUNTIME_JS) assert.ok(!read(f).includes("storage.sync"), `${f} uses chrome.storage.sync`);
});

test("settings export leaves the keys out", () => {
  const src = read("settings.js");
  const start = src.indexOf('$("btn-export").addEventListener');
  const end = src.indexOf("JSON.stringify(settings", start);
  assert.ok(start > 0 && end > start, "export handler found");
  assert.doesNotMatch(src.slice(start, end), /ApiKey/);
});

test("scripts that run inside web pages never read extension storage (where the keys live)", () => {
  const manifest = JSON.parse(read("manifest.json"));
  const pageScripts = new Set([
    ...manifest.content_scripts.flatMap((c) => c.js),
    // and the files injected on demand with chrome.scripting.executeScript
    ...["background.js", "popup.js", "recorder.js"].flatMap((f) =>
      [...read(f).matchAll(/files:\s*\[([^\]]*)\]/g)].flatMap((m) => [...m[1].matchAll(/["']([^"']+\.js)["']/g)].map((x) => x[1]))),
  ]);
  assert.ok(pageScripts.has("content.js"));
  assert.ok(pageScripts.has("recording-controls.js") && pageScripts.has("gif-recording-controls.js"));
  for (const f of pageScripts) assert.ok(!read(f).includes("chrome.storage"), `${f} reads chrome.storage`);
});

test("the popup only learns whether a key exists, never the key", () => {
  const src = read("background.js");
  const i = src.indexOf('msg.type === "CHECK_API_KEY"');
  const block = src.slice(i, src.indexOf("return true;", i));
  assert.match(block, /sendResponse\(\{ ok: !!keyMap\[provider\], provider \}\)/);
});

test("users are told where their voice goes", () => {
  const sentence = "sends your audio to Google's speech service to turn it into text. BugReporter never receives or stores the audio";
  assert.ok(read("settings.html").includes(sentence), "Settings → Voice Input");
  assert.ok(read("README.md").includes(sentence), "README Privacy");
  assert.match(read("batch.html"), /Chrome sends the audio to Google's speech service/, "batch dictation tip");
  // BugReporter itself never handles audio: no recorder/upload of the mic stream in the dictation code.
  const speech = read("lib/speech.js");
  assert.doesNotMatch(speech, /MediaRecorder|fetch\(|sendMessage/);
});

test("the Settings note matches these promises", () => {
  const html = read("settings.html");
  assert.match(html, /Your key stays on this device/);
  assert.match(html, /BugReporter has no server, so we never see it/);
  assert.match(html, /isn't synced, and it isn't included when you export settings/);
  assert.match(html, /saved unencrypted in your browser profile/);
});
