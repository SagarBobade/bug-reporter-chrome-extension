const test = require("node:test");
const assert = require("node:assert/strict");
const U = require("../lib/ticket-utils.js");
const { loadBackground, jsonResponse, plain } = require("./helpers/load-background.js");

// ── Milestone rules ───────────────────────────────────────────────────────────
test("milestone series is 50, 100, 250, 500, 1000, then every 1000", () => {
  assert.deepEqual([0, 49, 50, 99, 100, 249, 250, 499, 500, 999, 1000, 1999, 2000, 3500].map(U.highestMilestoneAtMost),
    [0, 0, 50, 50, 100, 100, 250, 250, 500, 500, 1000, 1000, 2000, 3000]);
  assert.deepEqual([0, 49, 50, 73, 250, 999, 1000, 1500].map(U.nextMilestoneAfter),
    [50, 50, 100, 100, 500, 1000, 2000, 2000]);
});

test("a new user is celebrated at exactly 50", () => {
  let st = null;
  for (let n = 0; n < 49; n++) {
    const r = U.evaluateMilestone(st, n, n + 1);
    assert.equal(r.celebrate, null);
    st = r.state;
  }
  const r = U.evaluateMilestone(st, 49, 50);
  assert.equal(r.celebrate, 50);
  assert.deepEqual(r.state, { lastCelebrated: 50, pending: 50 });
  assert.equal(U.evaluateMilestone(r.state, 50, 51).celebrate, null, "never twice");
});

test("existing users start from their next milestone", () => {
  // Updated with 73 tickets and no milestone state yet: 50 is not celebrated late.
  let r = U.evaluateMilestone(undefined, 73, 74);
  assert.equal(r.celebrate, null);
  assert.equal(r.state.lastCelebrated, 50);
  // …but 100 is.
  r = U.evaluateMilestone({ lastCelebrated: 50, pending: null }, 99, 100);
  assert.equal(r.celebrate, 100);
  // Someone at 49 on update still gets their 50.
  assert.equal(U.evaluateMilestone(null, 49, 50).celebrate, 50);
});

test("jumping past a milestone celebrates the highest one reached", () => {
  assert.equal(U.evaluateMilestone({ lastCelebrated: 50, pending: null }, 98, 260).celebrate, 250);
});

test("an earlier pending milestone is replaced by a newer one", () => {
  const r = U.evaluateMilestone({ lastCelebrated: 50, pending: 50 }, 99, 100);
  assert.deepEqual(r.state, { lastCelebrated: 100, pending: 100 });
});

test("ordinal and share text", () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 50, 100, 250, 1000].map(U.ordinal),
    ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "50th", "100th", "250th", "1000th"]);
  const text = U.milestonePostText(250, "https://chromewebstore.google.com/detail/abc");
  assert.match(text, /my 250th bug report with BugReporter/);
  assert.match(text, /https:\/\/chromewebstore\.google\.com\/detail\/abc/);
});

// ── Background: counting and milestones ───────────────────────────────────────
const settings = { bugReporterSettings: { aiProvider: "anthropic", anthropicApiKey: "k", enabledSections: ["summary"] } };
const okReply = (usage = { input_tokens: 10, output_tokens: 5 }) => jsonResponse(200, {
  stop_reason: "end_turn", content: [{ type: "text", text: "## Summary\nX" }], ...(usage ? { usage } : {})
});
async function waitFor(fn) {
  for (let i = 0; i < 200; i++) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); }
  throw new Error("timed out");
}

test("every generation counts, even without token usage from the provider", async () => {
  const bg = loadBackground({ storage: settings, fetch: async () => okReply(null) });
  await bg.send({ type: "GENERATE_TICKET", payload: { screenshots: [], audioNote: "n" } });
  await waitFor(() => bg.sent.find((m) => m.type === "GENERATION_COMPLETE"));
  assert.deepEqual(plain(bg.store.bugReporterUsageStats), { totalTokens: 0, ticketCount: 1 });
});

test("batch tickets finishing together are all counted", async () => {
  const bg = loadBackground({ storage: settings, fetch: async () => okReply() });
  await Promise.all(Array.from({ length: 6 }, (_, i) =>
    bg.send({ type: "GENERATE_BATCH_TICKET", jobId: `j${i}`, payload: { screenshots: [], audioNote: "n" } })));
  assert.equal(bg.store.bugReporterUsageStats.ticketCount, 6);
  assert.equal(bg.store.bugReporterUsageStats.totalTokens, 90);
});

test("the 50th ticket carries the milestone and leaves it pending until seen", async () => {
  const bg = loadBackground({
    storage: { ...settings, bugReporterUsageStats: { totalTokens: 0, ticketCount: 49 }, bugReporterMilestones: { lastCelebrated: 0, pending: null } },
    fetch: async () => okReply()
  });
  await bg.send({ type: "GENERATE_TICKET", payload: { screenshots: [], audioNote: "n" } });
  const done = await waitFor(() => bg.sent.find((m) => m.type === "GENERATION_COMPLETE"));
  assert.equal(done.milestone, 50);
  assert.equal(bg.store.bugReporterGenerationState.milestone, 50);
  assert.deepEqual(plain(bg.store.bugReporterMilestones), { lastCelebrated: 50, pending: 50 });
  assert.deepEqual(plain(await bg.send({ type: "MILESTONE_SEEN" })), { ok: true });
  assert.deepEqual(plain(bg.store.bugReporterMilestones), { lastCelebrated: 50, pending: null });
});

test("a batch ticket can reach a milestone too", async () => {
  const bg = loadBackground({
    storage: { ...settings, bugReporterUsageStats: { totalTokens: 0, ticketCount: 99 }, bugReporterMilestones: { lastCelebrated: 50, pending: null } },
    fetch: async () => okReply()
  });
  const res = plain(await bg.send({ type: "GENERATE_BATCH_TICKET", jobId: "j", payload: { screenshots: [], audioNote: "n" } }));
  assert.equal(res.milestone, 100);
});

test("an existing user at 73 is not celebrated late for 50", async () => {
  const bg = loadBackground({ storage: { ...settings, bugReporterUsageStats: { totalTokens: 0, ticketCount: 73 } }, fetch: async () => okReply() });
  const res = plain(await bg.send({ type: "GENERATE_BATCH_TICKET", jobId: "j", payload: { screenshots: [], audioNote: "n" } }));
  assert.equal(res.milestone, null);
  assert.deepEqual(plain(bg.store.bugReporterMilestones), { lastCelebrated: 50, pending: null });
});

test("refinements and splits add tokens but never count as tickets", async () => {
  const bg = loadBackground({ storage: settings, fetch: async () => okReply() });
  await bg.send({ type: "REFINE_NOTE", payload: { note: "x" } });
  assert.deepEqual(plain(bg.store.bugReporterUsageStats), { totalTokens: 15, ticketCount: 0 });
  assert.equal(bg.store.bugReporterMilestones, undefined);
});

// ── Background: dictation routing ─────────────────────────────────────────────
test("chat dictation is never saved into the bug description", async () => {
  const bg = loadBackground({ storage: { bugReporterSession: { screenshots: [], note: "Original description" } } });
  bg.send({ type: "MIC_TRANSCRIPT", text: "make it shorter", target: "chat" });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(bg.store.bugReporterSession.note, "Original description");
  bg.send({ type: "MIC_TRANSCRIPT", text: "Save button broken", target: "note" });
  await waitFor(() => bg.store.bugReporterSession.note === "Save button broken");
  // Older content scripts send no target: treated as the description.
  bg.send({ type: "MIC_TRANSCRIPT", text: "Legacy words" });
  await waitFor(() => bg.store.bugReporterSession.note === "Legacy words");
});
