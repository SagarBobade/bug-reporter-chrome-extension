// Default ticket-writing settings: what new installs get, and how existing users
// move to new defaults without losing anything they changed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const U = require("../lib/ticket-utils.js");
const { loadBackground, jsonResponse, plain } = require("./helpers/load-background");

const DEFAULTS = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "setting-data.json"), "utf8"));
const OLD = Object.fromEntries(Object.entries(U.PREVIOUS_DEFAULTS).map(([k, v]) => [k, v[0]]));

test("the current defaults aren't listed as previous ones", () => {
  for (const [field, old] of Object.entries(U.PREVIOUS_DEFAULTS)) {
    assert.ok(field in DEFAULTS, field);
    assert.ok(!old.some((v) => JSON.stringify(v) === JSON.stringify(DEFAULTS[field])), field);
  }
});

test("new defaults: Environment is on, titles have a length limit, no guessing", () => {
  assert.deepEqual(DEFAULTS.enabledSections, ["summary", "environment", "steps", "expected", "actual", "impact"]);
  assert.match(DEFAULTS.summaryGuidelines, /80 characters/);
  assert.doesNotMatch(DEFAULTS.summaryFormat, /Module/);
  assert.match(DEFAULTS.descriptionGuidelines, /No "Observe"/);
  assert.match(DEFAULTS.extraInstructions, /Don't guess/);
});

test("fields still on an old default move to the new one", () => {
  const { settings, updated } = U.upgradeUnchangedDefaults({ ...OLD, aiProvider: "openai", openaiApiKey: "k" }, DEFAULTS);
  for (const f of ["summaryFormat", "summaryGuidelines", "descriptionGuidelines", "extraInstructions", "enabledSections"]) {
    assert.deepEqual(settings[f], DEFAULTS[f], f);
  }
  assert.equal(updated.length, 5);
  assert.equal(settings.openaiApiKey, "k");
  assert.equal(settings.aiProvider, "openai");
});

test("both shipped versions of the title rules are recognised, even trimmed or reordered", () => {
  assert.equal(U.PREVIOUS_DEFAULTS.summaryGuidelines.length, 2);
  for (const old of U.PREVIOUS_DEFAULTS.summaryGuidelines) {
    assert.deepEqual(U.upgradeUnchangedDefaults({ summaryGuidelines: `  ${old}\n` }, DEFAULTS).updated, ["summaryGuidelines"]);
  }
  const reordered = [...OLD.enabledSections].reverse();
  assert.deepEqual(U.upgradeUnchangedDefaults({ enabledSections: reordered }, DEFAULTS).updated, ["enabledSections"]);
});

test("anything the user changed is kept", () => {
  const mine = {
    summaryFormat: "[JIRA-AREA] what broke",
    summaryGuidelines: OLD.summaryGuidelines + "\n- Mention the tenant",
    descriptionGuidelines: "",
    extraInstructions: "Write in German",
    enabledSections: [...OLD.enabledSections, "priority"],
  };
  const { settings, updated } = U.upgradeUnchangedDefaults(mine, DEFAULTS);
  assert.deepEqual(updated, []);
  assert.deepEqual(settings, mine);
});

test("missing fields stay missing, and running it twice changes nothing more", () => {
  const once = U.upgradeUnchangedDefaults({ summaryFormat: OLD.summaryFormat }, DEFAULTS);
  assert.deepEqual(Object.keys(once.settings), ["summaryFormat"]);
  assert.deepEqual(U.upgradeUnchangedDefaults(once.settings, DEFAULTS).updated, []);
});

const settingsFetch = async (url) => {
  assert.match(String(url), /setting-data\.json$/);
  return jsonResponse(200, JSON.parse(JSON.stringify(DEFAULTS)));
};
const fire = async (bg, reason) => {
  for (const fn of bg.listeners.installed) await fn({ reason });
};

test("an extension update applies the new defaults to unchanged settings only", async () => {
  const bg = loadBackground({
    storage: { bugReporterSettings: { ...OLD, extraInstructions: "Mine", anthropicApiKey: "k" } },
    fetch: settingsFetch,
  });
  await fire(bg, "update");
  const s = plain(bg.store.bugReporterSettings);
  assert.equal(s.summaryFormat, DEFAULTS.summaryFormat);
  assert.deepEqual(s.enabledSections, DEFAULTS.enabledSections);
  assert.equal(s.extraInstructions, "Mine");
  assert.equal(s.anthropicApiKey, "k");
});

test("an update with no saved settings writes nothing", async () => {
  const bg = loadBackground({ fetch: settingsFetch });
  await fire(bg, "update");
  assert.equal(bg.store.bugReporterSettings, undefined);
});

test("the prompt tells the AI not to invent details", () => {
  const bg = loadBackground();
  const { systemPrompt } = bg.ctx.buildPrompt({ pageUrl: "u", pageTitle: "t", settings: DEFAULTS });
  assert.match(systemPrompt, /Don't invent page paths, field values, error messages, user roles or steps/);
});
