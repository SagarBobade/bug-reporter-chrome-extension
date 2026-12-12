const test = require("node:test");
const assert = require("node:assert/strict");
const U = require("../lib/ticket-utils.js");
const { loadBackground, jsonResponse, plain } = require("./helpers/load-background.js");

// ── Spoken separators ─────────────────────────────────────────────────────────
test("'next bug' / 'new issue' / 'another problem' start new items", () => {
  assert.equal(
    U.applyVoiceCommands("the save button on profile does nothing next bug date picker shows yesterday in safari. New issue: typo on checkout another problem login banner overlaps"),
    "The save button on profile does nothing\n- Date picker shows yesterday in safari\n- Typo on checkout\n- Login banner overlaps"
  );
});

test("separator said first, twice, or last behaves sensibly", () => {
  assert.equal(U.applyVoiceCommands("next bug the cart total is wrong"), "The cart total is wrong");
  assert.equal(U.applyVoiceCommands("cart wrong next bug next bug login broken"), "Cart wrong\n- Login broken");
  assert.equal(U.applyVoiceCommands("cart wrong next bug"), "Cart wrong\n- ");
  assert.equal(U.applyVoiceCommands("next issue"), "");
  assert.equal(U.applyVoiceCommands("   "), "");
});

test("ordinary words containing 'new' or 'bug' are left alone", () => {
  assert.equal(U.applyVoiceCommands("the new user form has a debug panel showing"), "The new user form has a debug panel showing");
  assert.equal(U.applyVoiceCommands("bug reports page is slow"), "Bug reports page is slow");
});

test("mergeDictation always starts a new item after existing text", () => {
  assert.equal(U.mergeDictation("", "save does nothing next bug login broken"), "- Save does nothing\n- Login broken");
  assert.equal(U.mergeDictation("- Typed item\n\n", "login broken"), "- Typed item\n- Login broken");
  assert.equal(U.mergeDictation("Typed line", "next bug login broken"), "Typed line\n- Login broken");
  assert.equal(U.mergeDictation("- Typed item", ""), "- Typed item");
});

test("dictated items work with Split by line's bullet handling", () => {
  const text = U.mergeDictation("", "save does nothing next bug login broken next bug typo on checkout");
  const lines = text.split("\n").map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim()).filter(Boolean);
  assert.deepEqual(lines, ["Save does nothing", "Login broken", "Typo on checkout"]);
});

// ── Split prompt ──────────────────────────────────────────────────────────────
test("split prompt covers spoken notes, and flags dictated input", () => {
  const bg = loadBackground();
  const typed = bg.ctx.buildSplitPrompt({ text: "- a\n- b" });
  const spoken = bg.ctx.buildSplitPrompt({ text: "um so the save button", spoken: true, domainContext: "Film production" });
  for (const p of [typed, spoken]) {
    assert.match(p.systemPrompt, /transcript of the tester talking/);
    assert.match(p.systemPrompt, /self-corrections/);
    assert.match(p.systemPrompt, /belong together in one entry/);
    assert.match(p.systemPrompt, /"also" often just adds detail/);
    assert.match(p.systemPrompt, /Reply with JSON only/);
  }
  assert.doesNotMatch(typed.userPrompt, /dictated by voice/);
  assert.match(spoken.userPrompt, /dictated by voice/);
  assert.match(spoken.userPrompt, /<notes>\num so the save button\n<\/notes>/);
  assert.match(spoken.systemPrompt, /PRODUCT CONTEXT: Film production/);
});

test("SPLIT_ISSUES passes the spoken flag through to the prompt", async () => {
  const bodies = [];
  const bg = loadBackground({
    storage: { bugReporterSettings: { aiProvider: "anthropic", anthropicApiKey: "k" } },
    fetch: async (url, init) => {
      bodies.push(JSON.parse(init.body));
      return jsonResponse(200, { stop_reason: "end_turn", content: [{ type: "text", text: '{"issues":[{"title":"Save does nothing","details":"On Profile.","duplicateOf":null}]}' }], usage: { input_tokens: 1, output_tokens: 1 } });
    }
  });
  const spoken = plain(await bg.send({ type: "SPLIT_ISSUES", text: "um the save button does nothing", spoken: true }));
  assert.equal(spoken.ok, true);
  assert.match(bodies[0].messages[0].content.at(-1).text, /dictated by voice/);
  await bg.send({ type: "SPLIT_ISSUES", text: "- save does nothing" });
  assert.doesNotMatch(bodies[1].messages[0].content.at(-1).text, /dictated by voice/);
});
