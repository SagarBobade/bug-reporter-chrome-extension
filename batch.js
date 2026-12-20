// batch.js — create several tickets at once.
//
// Flow: 1) paste a rough list → split into issues (AI or one-per-line)
//       2) review: edit/merge/remove, attach screenshots, set page per issue
//       3) generate one ticket per issue (2 at a time) → copy, copy all, CSV.
//
// Everything lives in chrome.storage (BATCH_KEY), so a reload or closed tab
// doesn't lose work. Each ticket is a separate, full-quality AI request.

const BATCH_KEY = "bugReporterBatch";
const LAUNCH_KEY = "bugReporterBatchLaunch";
const SESSION_KEY = "bugReporterSession";
const CONCURRENCY = 2;
const MAX_POOL = 12;

const $ = (id) => document.getElementById(id);

let batch = null;
let hasApiKey = true;
let enabledFields = ["component", "severity"]; // "Popup options" in Settings
const PAGE_TITLE = document.title;
const SEVERITIES = ["Critical", "High", "Medium", "Low"];
const activeJobs = new Set();

// ── Persistence ───────────────────────────────────────────────────────────────
let saveTimer = null;
function save(immediate = false) {
  clearTimeout(saveTimer);
  const write = () => chrome.storage.local.set({ [BATCH_KEY]: batch });
  if (immediate) return write();
  saveTimer = setTimeout(write, 300);
}

function newBatch(launch, sessionShots) {
  return {
    version: 1,
    createdAt: Date.now(),
    launchedAt: launch?.at || 0,
    target: {
      tabId: launch?.targetTabId || null,
      pageUrl: launch?.pageUrl || "",
      pageTitle: launch?.pageTitle || ""
    },
    env: null,
    rawText: "",
    rawTextSpoken: false, // some of rawText was dictated — the split prompt adapts
    pool: (sessionShots || []).slice(0, MAX_POOL),
    issues: [],
    phase: "input"
  };
}

function newIssue(fields = {}) {
  return {
    id: `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    include: true,
    title: fields.title || "",
    details: fields.details || "",
    duplicateOf: null,      // id of the earlier issue this may duplicate
    shots: [],              // indexes into batch.pool
    pageUrl: "",            // empty = the batch's target page
    component: "",
    severity: "",           // "" = not set, the AI decides from the text
    status: "pending",      // pending | queued | generating | done | failed | cancelled
    ticket: "",
    error: "",
    truncated: false,
    historyId: null,
    copied: false,
    keepTicket: false,      // regenerating: the ticket stays until a new one arrives
    previousTicket: null,   // { ticket, historyId, chat, truncated } for "Restore previous"
    editDraft: null,        // text being edited by hand; null = not editing
    // Refine with AI (per ticket)
    chat: [],             // [{ role: "user" | "ai", content }]
    refineOpen: false,
    refineDraft: "",
    refinePending: null   // feedback in flight; restored to the input if the page reloads
  };
}

// ── Init ──────────────────────────────────────────────────────────────────────
async function init() {
  $("max-issues").textContent = TicketUtils.MAX_BATCH_ISSUES;
  const r = await chrome.storage.local.get([BATCH_KEY, LAUNCH_KEY, SESSION_KEY]);
  const launch = r[LAUNCH_KEY];
  const sessionShots = r[SESSION_KEY]?.screenshots || [];
  batch = r[BATCH_KEY];

  const freshLaunch = launch && launch.at > (batch?.launchedAt || 0);
  const batchHasWork = !!batch && (batch.rawText.trim() || batch.issues.length);
  if (!batch) {
    batch = newBatch(launch, sessionShots);
  } else if (freshLaunch && !batchHasWork) {
    // Opened again from the popup before any work was done: follow the new page.
    batch = newBatch(launch, sessionShots);
  } else if (freshLaunch && launch.rawText &&
             confirm("You have a batch in progress. Replace it with the issues from the popup?")) {
    batch = newBatch(launch, sessionShots);
  }
  // Text handed over from the popup ("Open as batch") is used once.
  if (freshLaunch && launch.rawText && batch.launchedAt === launch.at && !batch.rawText) {
    batch.rawText = launch.rawText;
  }
  // Either way this launch has been handled — don't ask again on reload.
  if (freshLaunch) batch.launchedAt = launch.at;

  // Requests can't survive a reload of this page — offer a retry instead.
  for (const issue of batch.issues) {
    // Batches saved by an older version lack newer fields: fill them in.
    Object.assign(issue, { ...newIssue(), ...issue });
    if (issue.refinePending) {
      // A refine was running when the page closed: put the message back.
      const last = issue.chat[issue.chat.length - 1];
      if (last && last.role === "user" && last.content === issue.refinePending) issue.chat.pop();
      if (!issue.refineDraft) issue.refineDraft = issue.refinePending;
      issue.refinePending = null;
      issue.refineOpen = true;
    }
    if (issue.status === "generating" || issue.status === "queued") {
      settle(issue, "failed", "Interrupted because this page was closed or reloaded.");
    }
  }

  await loadSetup();

  $("raw-text").value = batch.rawText;
  save(true);
  renderAll();
  showPendingMilestone($("milestone-slot"));

  // A key added (or removed) in the Settings tab takes effect here right away.
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== "local" || !changes.bugReporterSettings) return;
    const fieldsBefore = enabledFields.join();
    await loadSetup();
    updateSplitUI();
    if (batch.phase !== "review") return;
    if (enabledFields.join() !== fieldsBefore) renderIssues(); else updateReviewBar();
  });
}

async function loadSetup() {
  const [keyCheck, stored] = await Promise.all([
    chrome.runtime.sendMessage({ type: "CHECK_API_KEY" }).catch(() => null),
    chrome.storage.local.get("bugReporterSettings")
  ]);
  hasApiKey = !!keyCheck?.ok;
  $("key-banner").hidden = hasApiKey;
  enabledFields = stored.bugReporterSettings?.enabledFields || ["component", "severity"];
}

// ── Steps ─────────────────────────────────────────────────────────────────────
const PHASES = ["input", "review", "results"];

const isWorking = () => batch.issues.some((i) => i.status === "queued" || i.status === "generating");

// A step opens once it has something to show, and not while the AI is working.
function canOpen(phase) {
  if (phase === batch.phase) return true;
  if (splitRun || isWorking() || activeRefines.size) return false;
  if (phase === "review") return batch.issues.length > 0;
  if (phase === "results") return batch.issues.some((i) => i.status !== "pending");
  return true;
}

function renderSteps() {
  PHASES.forEach((name, i) => {
    const el = $(`step-${name}`);
    const current = name === batch.phase;
    el.classList.toggle("active", current);
    el.classList.toggle("done", i < PHASES.indexOf(batch.phase));
    el.disabled = !canOpen(name);
    if (current) el.setAttribute("aria-current", "step"); else el.removeAttribute("aria-current");
  });
  const n = batch.issues.length;
  $("btn-to-review").hidden = !n;
  $("btn-to-review").disabled = !canOpen("review");
  $("btn-to-review").textContent = `Back to review (${n} issue${n === 1 ? "" : "s"}) →`;
}

function setPhase(phase) {
  stopDictation();
  stopRefineDictation();
  if (phase === "results") dismissUndo();
  batch.phase = phase;
  save(true);
  renderAll();
  // The button that was clicked is gone now; carry on from the new step's heading.
  document.querySelector(`#section-${phase} h2`)?.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

// What's going on, readable from another tab.
function updateTitle() {
  const all = batch.issues.filter((i) => i.status !== "pending");
  const n = (s) => all.filter((i) => i.status === s).length;
  let prefix = "";
  if (splitRun) prefix = "Splitting…";
  else if (batch.phase === "results" && isWorking()) prefix = `(${n("done")}/${all.length}) Generating…`;
  else if (batch.phase === "results" && n("failed")) prefix = `⚠ ${n("failed")} failed`;
  else if (batch.phase === "results" && n("done")) prefix = `✓ ${n("done")} ready`;
  document.title = prefix ? `${prefix} · ${PAGE_TITLE}` : PAGE_TITLE;
}

// ── Undo ──────────────────────────────────────────────────────────────────────
// Only the latest removal can be undone: positions would no longer match after
// another one.
let undoToast = null;
function offerUndo(message, undo) {
  dismissUndo();
  undoToast = showToast(message, "info", 8000, { label: "Undo", onClick: () => { undoToast = null; undo(); } });
}
function dismissUndo() {
  undoToast?.dismiss();
  undoToast = null;
}

// ── Screenshot viewer ─────────────────────────────────────────────────────────
let viewerIndex = 0;
function openViewer(index) {
  showInViewer(index);
  $("viewer").showModal();
}
function showInViewer(index) {
  const n = batch.pool.length;
  viewerIndex = (index + n) % n;
  $("viewer-img").src = batch.pool[viewerIndex];
  $("viewer-img").alt = `Screenshot ${viewerIndex + 1}`;
  $("viewer-label").textContent = `Screenshot ${viewerIndex + 1} of ${n}`;
  $("viewer-prev").hidden = $("viewer-next").hidden = n < 2;
}
$("viewer-prev").addEventListener("click", () => showInViewer(viewerIndex - 1));
$("viewer-next").addEventListener("click", () => showInViewer(viewerIndex + 1));
$("viewer-close").addEventListener("click", () => $("viewer").close());
$("viewer").addEventListener("click", (e) => { if (e.target === $("viewer")) $("viewer").close(); }); // backdrop
$("viewer").addEventListener("keydown", (e) => {
  if (batch.pool.length < 2 || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
  e.preventDefault();
  showInViewer(viewerIndex + (e.key === "ArrowRight" ? 1 : -1));
});

// ── Rendering ─────────────────────────────────────────────────────────────────
function renderAll() {
  const p = batch.phase;
  $("target-label").textContent = batch.target.pageUrl
    ? `Page: ${batch.target.pageTitle || batch.target.pageUrl} — ${batch.target.pageUrl}`
    : "";
  $("section-input").hidden = p !== "input";
  $("section-pool").hidden = p === "results";
  $("section-review").hidden = p !== "review";
  $("review-bar").hidden = p !== "review";
  $("section-results").hidden = p !== "results";

  renderSteps();
  updateSplitUI();
  updateTitle();
  renderPool();
  if (p === "review") renderIssues();
  if (p === "results") renderResults();
}

function renderPool() {
  const pool = $("pool");
  pool.replaceChildren();
  $("btn-pool-copy-all").hidden = batch.pool.length < 2;
  if (!batch.pool.length) {
    const empty = document.createElement("span");
    empty.className = "pool-empty";
    empty.textContent = "No screenshots yet.";
    pool.appendChild(empty);
    return;
  }
  batch.pool.forEach((src, i) => {
    const item = document.createElement("div");
    item.className = "pool-item media-item";
    const img = document.createElement("img");
    img.src = src;
    img.alt = "";
    const open = document.createElement("button");
    open.type = "button";
    open.className = "pool-open";
    open.title = "Click to enlarge";
    open.setAttribute("aria-label", `Enlarge screenshot ${i + 1}`);
    open.appendChild(img);
    open.addEventListener("click", () => openViewer(i));
    const num = document.createElement("span");
    num.className = "num";
    num.textContent = `#${i + 1}`;
    const del = document.createElement("button");
    del.className = "del";
    del.textContent = "✕";
    del.title = `Remove screenshot ${i + 1}`;
    del.setAttribute("aria-label", `Remove screenshot ${i + 1}`);
    del.addEventListener("click", () => removePoolImage(i));
    const copy = makeMediaCopyButton(`Copy screenshot ${i + 1}`, async () => {
      await copyPng(await dataUrlToPngBlob(src));
      showToast(`Screenshot ${i + 1} copied`, "success");
    });
    item.append(open, num, del, copy);
    pool.appendChild(item);
  });
}

function issueNumber(issueId) {
  return batch.issues.findIndex((x) => x.id === issueId) + 1;
}

function renderIssues() {
  const list = $("issue-list");
  list.replaceChildren();
  batch.issues.forEach((issue, index) => list.appendChild(buildIssueCard(issue, index)));
  updateReviewBar();
}

function buildIssueCard(issue, index) {
  const card = document.createElement("article");
  card.className = "issue" + (issue.include ? "" : " excluded");

  // Left column: include checkbox + number
  const head = document.createElement("label"); // clicking the number ticks the box
  head.className = "issue-head";
  const include = document.createElement("input");
  include.type = "checkbox";
  include.checked = issue.include;
  include.setAttribute("aria-label", `Include issue ${index + 1}`);
  include.addEventListener("change", () => {
    issue.include = include.checked;
    card.classList.toggle("excluded", !issue.include);
    save();
    showBlankNote();
    updateReviewBar();
  });
  const num = document.createElement("span");
  num.className = "issue-num";
  num.textContent = `#${index + 1}`;
  head.append(include, num);

  // Right column: fields
  const body = document.createElement("div");
  body.className = "issue-body";

  const titleId = `title-${issue.id}`;
  const titleLabel = document.createElement("label");
  titleLabel.htmlFor = titleId;
  titleLabel.textContent = "Title";
  const title = document.createElement("input");
  title.type = "text";
  title.id = titleId;
  title.className = "issue-title";
  title.value = issue.title;
  title.addEventListener("input", () => { issue.title = title.value; markEdited(issue); save(); showBlankNote(); updateReviewBar(); });

  const detailsId = `details-${issue.id}`;
  const detailsLabel = document.createElement("label");
  detailsLabel.htmlFor = detailsId;
  detailsLabel.textContent = "Details";
  const details = document.createElement("textarea");
  details.id = detailsId;
  details.className = "issue-details";
  details.value = issue.details;
  details.placeholder = "What happens, where, and what you expected";
  details.addEventListener("input", () => { issue.details = details.value; markEdited(issue); save(); showBlankNote(); updateReviewBar(); });

  const blankNote = document.createElement("p");
  blankNote.className = "issue-note";
  blankNote.textContent = "This issue is blank, so no ticket will be made for it. Add a title or details.";
  function showBlankNote() { blankNote.hidden = !issue.include || !isBlank(issue); }
  showBlankNote();

  body.append(titleLabel, title, detailsLabel, details, blankNote);

  const context = buildContextFields(issue);
  if (context) body.appendChild(context);

  // Possible duplicate
  const dupOf = issue.duplicateOf && batch.issues.find((x) => x.id === issue.duplicateOf);
  if (dupOf) {
    const dup = document.createElement("div");
    dup.className = "dup";
    const text = document.createElement("span");
    text.textContent = `Possible duplicate of #${issueNumber(dupOf.id)}`;
    const merge = document.createElement("button");
    merge.className = "btn btn-secondary btn-sm";
    merge.textContent = `Merge into #${issueNumber(dupOf.id)}`;
    merge.addEventListener("click", () => mergeInto(issue, dupOf));
    const keep = document.createElement("button");
    keep.className = "btn btn-ghost btn-sm";
    keep.textContent = "Keep separate";
    keep.addEventListener("click", () => { issue.duplicateOf = null; save(); renderIssues(); });
    dup.append(text, merge, keep);
    body.appendChild(dup);
  }

  // Screenshots from the pool
  if (batch.pool.length) {
    const shotsLabel = document.createElement("label");
    shotsLabel.textContent = "Screenshots";
    shotsLabel.id = `shots-${issue.id}`;
    const chips = document.createElement("div");
    chips.className = "chips";
    chips.setAttribute("role", "group");
    chips.setAttribute("aria-labelledby", shotsLabel.id);
    batch.pool.forEach((src, i) => {
      const chip = document.createElement("button");
      chip.className = "chip";
      chip.type = "button";
      chip.setAttribute("aria-pressed", String(issue.shots.includes(i)));
      chip.title = `Attach or detach screenshot #${i + 1}`;
      chip.setAttribute("aria-label", `Attach screenshot ${i + 1} to issue ${index + 1}`);
      const img = document.createElement("img");
      img.src = src;
      img.alt = "";
      const tag = document.createElement("span");
      tag.textContent = `#${i + 1}`;
      chip.append(img, tag);
      chip.addEventListener("click", () => {
        issue.shots = issue.shots.includes(i) ? issue.shots.filter((x) => x !== i) : [...issue.shots, i].sort((a, b) => a - b);
        chip.setAttribute("aria-pressed", String(issue.shots.includes(i)));
        markEdited(issue);
        save();
        updateReviewBar();
      });
      const view = document.createElement("button");
      view.type = "button";
      view.className = "chip-view";
      view.title = "Enlarge";
      view.setAttribute("aria-label", `Enlarge screenshot ${i + 1}`);
      view.innerHTML = icons.eye;
      view.addEventListener("click", () => openViewer(i));
      const wrap = document.createElement("div");
      wrap.className = "chip-wrap";
      wrap.append(chip, view);
      chips.appendChild(wrap);
    });
    body.append(shotsLabel, chips);
  }

  // Page (defaults to the batch's page)
  const pageId = `page-${issue.id}`;
  const pageLabel = document.createElement("label");
  pageLabel.htmlFor = pageId;
  pageLabel.textContent = "Page URL";
  const page = document.createElement("input");
  page.type = "url";
  page.id = pageId;
  page.value = issue.pageUrl;
  page.placeholder = batch.target.pageUrl || "https://…";
  const pageError = document.createElement("p");
  pageError.className = "field-error";
  pageError.id = `${pageId}-error`;
  pageError.setAttribute("role", "alert");
  page.setAttribute("aria-describedby", pageError.id);
  const showPageError = (bad) => {
    page.setAttribute("aria-invalid", String(bad));
    pageError.hidden = !bad;
    pageError.textContent = bad ? "Enter a full page address, like https://example.com/page, or leave it empty." : "";
  };
  showPageError(TicketUtils.normalizePageUrl(issue.pageUrl) === null);
  page.addEventListener("input", () => {
    issue.pageUrl = page.value.trim();
    if (TicketUtils.normalizePageUrl(issue.pageUrl) !== null) showPageError(false);
    markEdited(issue);
    save();
    updateReviewBar();
  });
  page.addEventListener("change", () => {
    const url = TicketUtils.normalizePageUrl(page.value);
    showPageError(url === null);
    if (url === null) return;
    issue.pageUrl = page.value = url;
    save();
  });
  body.append(pageLabel, page, pageError);

  // Actions
  const actions = document.createElement("div");
  actions.className = "issue-actions";
  if (index > 0) {
    const up = document.createElement("button");
    up.className = "btn btn-ghost btn-sm";
    up.textContent = `Merge into #${index}`;
    up.title = "Combine this issue with the one above";
    up.addEventListener("click", () => mergeInto(issue, batch.issues[index - 1]));
    actions.appendChild(up);
  }
  const remove = document.createElement("button");
  remove.className = "btn btn-ghost btn-sm";
  remove.textContent = "Remove";
  remove.setAttribute("aria-label", `Remove issue ${index + 1}`);
  remove.addEventListener("click", () => removeIssue(issue));
  actions.appendChild(remove);
  body.appendChild(actions);

  card.append(head, body);
  return card;
}

function buildContextFields(issue) {
  const on = ["component", "severity"].filter((f) => enabledFields.includes(f));
  if (!on.length) return null;
  const row = document.createElement("div");
  row.className = "issue-context" + (on.length === 1 ? " one" : "");
  for (const name of on) {
    const label = document.createElement("label");
    label.htmlFor = `${name}-${issue.id}`;
    label.textContent = name === "component" ? "Component / Area" : "Severity";
    const field = document.createElement(name === "component" ? "input" : "select");
    field.id = label.htmlFor;
    if (name === "component") {
      field.type = "text";
      field.placeholder = "e.g. Checkout";
    } else {
      field.append(new Option("Let the AI decide", ""), ...SEVERITIES.map((s) => new Option(s, s)));
    }
    field.value = issue[name];
    field.addEventListener("input", () => { issue[name] = field.value; markEdited(issue); save(); updateReviewBar(); });
    const cell = document.createElement("div");
    cell.append(label, field);
    row.appendChild(cell);
  }
  return row;
}

// Component and severity count only while they're switched on in Settings.
const issueField = (issue, name) => (enabledFields.includes(name) ? issue[name].trim() : "");

function focusIssue(index) {
  const titles = document.querySelectorAll(".issue-title");
  (titles[Math.min(index, titles.length - 1)] || $("btn-add-issue")).focus();
}

function removeIssue(issue) {
  const index = batch.issues.indexOf(issue);
  const duplicates = batch.issues.filter((x) => x.duplicateOf === issue.id);
  batch.issues = batch.issues.filter((x) => x !== issue);
  duplicates.forEach((x) => { x.duplicateOf = null; });
  save();
  renderIssues();
  focusIssue(index);
  offerUndo(`Issue #${index + 1} removed`, () => {
    batch.issues.splice(index, 0, issue);
    duplicates.forEach((x) => { x.duplicateOf = issue.id; });
    save();
    renderAll();
    if (batch.phase === "review") focusIssue(index);
  });
}

// An edited issue no longer matches its ticket, so the next Generate redoes it.
function markEdited(issue) {
  if (issue.status !== "pending") issue.status = "pending";
}

const isBlank = (i) => !i.title.trim() && !i.details.trim();

function selectedIssues() {
  return batch.issues.filter((i) => i.include && !isBlank(i));
}

function updateReviewBar() {
  const sel = selectedIssues();
  const todo = sel.filter((i) => i.status !== "done");
  const tokens = TicketUtils.estimateBatchTokens(todo.map((i) => ({ imageCount: i.shots.length })));
  const ready = sel.length - todo.length;
  const blank = batch.issues.filter((i) => i.include && isBlank(i)).length;
  $("review-summary").textContent = !sel.length
    ? (blank ? "Add a title or details to at least one issue" : "Select at least one issue")
    : `${sel.length} of ${batch.issues.length} issues selected` +
      (blank ? ` · ${blank} blank, will be skipped` : "") +
      (ready ? ` · ${ready} already generated` : "") +
      (todo.length ? ` · roughly ${tokens.toLocaleString()} tokens` : "");
  $("btn-generate").textContent = !todo.length && sel.length
    ? "View tickets"
    : todo.length === 1 ? "Generate 1 ticket" : `Generate ${todo.length} tickets`;
  $("btn-generate").disabled = !sel.length || (!hasApiKey && todo.length > 0);
  renderSteps();
}

function renderResults() {
  const list = $("result-list");
  list.replaceChildren();
  const included = batch.issues.filter((i) => i.status !== "pending");
  included.forEach((issue) => list.appendChild(buildResultCard(issue)));
  updateProgress();
}

const STATUS_TEXT = {
  queued: "Queued",
  generating: "Generating…",
  done: "Ready",
  failed: "Failed",
  cancelled: "Cancelled"
};

function buildResultCard(issue) {
  const card = document.createElement("article");
  card.className = "result";
  card.dataset.id = issue.id;
  card.tabIndex = -1; // focused by script when its buttons are replaced
  const editing = issue.status === "done" && issue.editDraft !== null;
  const refining = activeRefines.has(issue.id);
  const working = issue.status === "queued" || issue.status === "generating";
  const addButton = (text, style, onClick) => {
    const b = document.createElement("button");
    b.className = `btn ${style} btn-sm`;
    b.textContent = text;
    b.addEventListener("click", onClick);
    head.appendChild(b);
    return b;
  };

  const head = document.createElement("div");
  head.className = "result-head";
  const title = document.createElement("span");
  title.className = "result-title";
  title.textContent = `#${issueNumber(issue.id)} ${issue.status === "done" ? TicketUtils.extractSummary(issue.ticket) || issue.title : issue.title || issue.details}`;
  const pill = document.createElement("span");
  pill.className = `pill ${issue.status}`;
  pill.textContent = STATUS_TEXT[issue.status] || issue.status;
  head.append(title, pill);

  if (issue.copied) {
    const copied = document.createElement("span");
    copied.className = "pill copied";
    copied.textContent = "Copied";
    head.appendChild(copied);
  }

  if (issue.status === "done" && !editing) {
    addButton("Copy", "btn-secondary", () => copyOne(issue));
    addButton("Edit", "btn-ghost", () => startEdit(issue)).disabled = refining;
    if (issue.previousTicket) {
      const restore = addButton("Restore previous", "btn-ghost", () => restorePrevious(issue));
      restore.title = "Swap back to the version before the last change";
      restore.disabled = refining;
    }
    addButton("Regenerate", "btn-ghost", () => {
      // A refine still running would overwrite the regenerated ticket.
      if (activeRefines.has(issue.id)) cancelRefine(issue, { silent: true });
      issue.keepTicket = true;
      queue([issue]);
    });
  }
  if (issue.status === "failed" || issue.status === "cancelled") {
    // Its text was edited after an earlier ticket was made; that one still exists.
    if (issue.ticket) addButton("Use earlier ticket", "btn-ghost", () => {
      Object.assign(issue, { status: "done", error: "" });
      save();
      rerenderResult(issue);
    });
    addButton("Retry", "btn-ghost", () => queue([issue]));
  }
  card.appendChild(head);

  if (editing) {
    card.appendChild(buildEditor(issue));
  } else if (issue.status === "done" || (working && issue.keepTicket && issue.ticket)) {
    const note = issue.error || (working ? "Writing a new version. This one stays until it's ready." : "");
    if (note) {
      const el = document.createElement("p");
      el.className = issue.error ? "result-error" : "result-note";
      el.textContent = note;
      card.appendChild(el);
    }
    const body = document.createElement("div");
    body.className = "result-body";
    // markdownToHtml escapes all model text before adding its own tags.
    body.innerHTML = TicketUtils.markdownToHtml(issue.ticket);
    card.appendChild(body);
    if (working) return card;
    if (issue.truncated) {
      const warn = document.createElement("div");
      warn.className = "result-error";
      warn.textContent = "The AI hit its output limit, so this ticket may be cut off. Check the end or regenerate.";
      card.appendChild(warn);
    }
    card.appendChild(issue.refineOpen ? buildRefinePanel(issue) : buildRefineBar(issue));
  } else if (issue.error && (issue.status === "failed" || issue.status === "cancelled")) {
    const err = document.createElement("div");
    err.className = "result-error";
    err.textContent = issue.error;
    card.appendChild(err);
  }
  return card;
}

function cardEl(issue) {
  return document.querySelector(`.result[data-id="${issue.id}"]`);
}

// ── Edit, previous version ────────────────────────────────────────────────────
function rememberTicket(issue) {
  issue.previousTicket = { ticket: issue.ticket, historyId: issue.historyId, chat: issue.chat.slice(), truncated: issue.truncated };
}

// Keeps Insights & history showing the text that is on this page.
function saveTicketToHistory(issue) {
  if (issue.historyId) chrome.runtime.sendMessage({ type: "HISTORY_SET_TICKET", id: issue.historyId, ticket: issue.ticket }).catch(() => {});
}

// Swaps the two versions, so restoring can itself be undone.
function restorePrevious(issue) {
  const previous = issue.previousTicket;
  if (!previous) return;
  rememberTicket(issue);
  Object.assign(issue, previous, { copied: false, error: "" });
  saveTicketToHistory(issue);
  save(true);
  rerenderResult(issue);
  cardEl(issue)?.focus({ preventScroll: true });
  showToast("Previous version restored", "success");
}

function startEdit(issue) {
  issue.refineOpen = false;
  stopRefineDictation();
  issue.editDraft = issue.ticket;
  save();
  rerenderResult(issue);
  const box = cardEl(issue)?.querySelector(".ticket-editor textarea");
  box?.focus();
  box?.setSelectionRange(0, 0);
}

function buildEditor(issue) {
  const wrap = document.createElement("div");
  wrap.className = "ticket-editor";
  const box = document.createElement("textarea");
  box.value = issue.editDraft;
  box.setAttribute("aria-label", `Ticket ${issueNumber(issue.id)} text`);
  box.addEventListener("input", () => { issue.editDraft = box.value; save(); });
  const row = document.createElement("div");
  row.className = "row end";
  const cancel = document.createElement("button");
  cancel.className = "btn btn-ghost btn-sm";
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", () => {
    issue.editDraft = null;
    save();
    rerenderResult(issue);
    cardEl(issue)?.focus({ preventScroll: true });
  });
  const done = document.createElement("button");
  done.className = "btn btn-primary btn-sm";
  done.textContent = "Save changes";
  done.addEventListener("click", () => {
    if (!commitEdit(issue)) { showToast("The ticket is empty. Write something or cancel.", "warning"); return; }
    rerenderResult(issue);
    cardEl(issue)?.focus({ preventScroll: true });
  });
  row.append(cancel, done);
  wrap.append(box, row);
  return wrap;
}

// Returns false when there is nothing to save as a ticket.
function commitEdit(issue) {
  const text = (issue.editDraft || "").trim();
  if (!text) return false;
  if (text !== issue.ticket.trim()) {
    rememberTicket(issue);
    Object.assign(issue, { ticket: text, truncated: false, copied: false, error: "" });
    saveTicketToHistory(issue);
  }
  issue.editDraft = null;
  save(true);
  return true;
}

// Copy all and Export use what's on screen, including edits not saved yet.
function commitOpenEdits() {
  batch.issues.forEach((i) => { if (i.status === "done" && i.editDraft !== null) commitEdit(i); });
}

// ── Refine with AI (per ticket) ───────────────────────────────────────────────
// Same behaviour as the popup's "Refine with AI": feedback (typed or dictated)
// rewrites this ticket; ■ stops a running refine and returns the message to the
// input; the ticket's history entry is updated by the background.
const activeRefines = new Map(); // issueId -> { requestId, cancelled, feedback }

function setRefineOpen(issue, open) {
  issue.refineOpen = open;
  if (!open) stopRefineDictation();
  save();
  rerenderResult(issue);
  if (open) cardEl(issue)?.querySelector(".refine-input")?.focus();
}

// Closed state: one clear call to action at the bottom of each ready ticket.
function buildRefineBar(issue) {
  const bar = document.createElement("button");
  bar.type = "button";
  bar.className = "refine-bar";
  bar.setAttribute("aria-expanded", "false");
  const label = document.createElement("span");
  label.className = "refine-bar-label";
  label.textContent = "✨ Refine with AI";
  const hint = document.createElement("span");
  hint.className = "refine-bar-hint";
  hint.textContent = issue.chat.length
    ? `${issue.chat.filter((m) => m.role === "user").length} change(s) so far · continue`
    : "Tell the AI what to change: shorter, more steps, different wording…";
  bar.append(label, hint);
  bar.addEventListener("click", () => setRefineOpen(issue, true));
  return bar;
}

function buildRefinePanel(issue) {
  const running = activeRefines.has(issue.id);
  const panel = document.createElement("div");
  panel.className = "refine-panel";

  const top = document.createElement("div");
  top.className = "refine-top";
  const heading = document.createElement("span");
  heading.className = "refine-heading";
  heading.textContent = "✨ Refine with AI";
  const close = document.createElement("button");
  close.type = "button";
  close.className = "refine-close";
  close.textContent = "✕";
  close.title = running ? "Close (the refine keeps running)" : "Close";
  close.setAttribute("aria-label", "Close Refine with AI");
  close.setAttribute("aria-expanded", "true");
  close.addEventListener("click", () => setRefineOpen(issue, false));
  top.append(heading, close);
  panel.appendChild(top);

  if (issue.chat.length) {
    const chat = document.createElement("div");
    chat.className = "refine-chat";
    chat.setAttribute("aria-live", "polite");
    for (const m of issue.chat) {
      const msg = document.createElement("div");
      msg.className = `refine-msg ${m.role === "user" ? "user" : "ai"}`;
      msg.textContent = m.content;
      chat.appendChild(msg);
    }
    if (running) {
      const wait = document.createElement("div");
      wait.className = "refine-msg ai pending";
      wait.textContent = "Refining…";
      chat.appendChild(wait);
    }
    panel.appendChild(chat);
  }

  const row = document.createElement("div");
  row.className = "refine-row";
  const input = document.createElement("textarea");
  input.className = "refine-input";
  input.rows = 2;
  input.placeholder = "e.g. Make it shorter, add a step for login, mention it only happens in Safari… (or dictate)";
  input.setAttribute("aria-label", `Feedback for ticket ${issueNumber(issue.id)}`);
  input.value = issue.refineDraft || "";
  input.addEventListener("input", () => { issue.refineDraft = input.value; save(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!activeRefines.has(issue.id)) refineTicket(issue);
    }
  });

  const mic = document.createElement("button");
  mic.type = "button";
  const dictatingHere = refineDictation?.isListening && refineDictTarget === issue.id;
  mic.className = "btn btn-secondary btn-sm refine-mic" + (dictatingHere ? " recording" : "");
  mic.textContent = dictatingHere ? "■" : "🎙";
  mic.title = dictatingHere ? "Stop dictating" : "Dictate feedback";
  mic.setAttribute("aria-label", mic.title);
  mic.setAttribute("aria-pressed", String(!!dictatingHere));
  mic.disabled = running;
  mic.addEventListener("click", () => toggleRefineDictation(issue));

  const send = document.createElement("button");
  send.type = "button";
  send.className = "btn btn-sm refine-send" + (running ? " stop" : " btn-primary");
  send.textContent = running ? "■ Stop" : "Refine";
  send.title = running ? "Stop refining" : "Send feedback to AI";
  send.setAttribute("aria-label", send.title);
  send.addEventListener("click", () => refineTicket(issue));

  row.append(input, mic, send);
  panel.appendChild(row);
  return panel;
}

async function refineTicket(issue) {
  if (activeRefines.has(issue.id)) { cancelRefine(issue); return; }
  stopRefineDictation();
  const input = cardEl(issue)?.querySelector(".refine-input");
  const feedback = (input?.value ?? issue.refineDraft ?? "").trim();
  if (!feedback || !issue.ticket) return;

  // History *before* this message: the background sends `feedback` separately.
  const priorHistory = issue.chat.slice();
  issue.chat.push({ role: "user", content: feedback });
  issue.refineDraft = "";
  issue.refinePending = feedback;
  const run = { requestId: `brefine-${issue.id}-${Date.now().toString(36)}`, cancelled: false, feedback };
  activeRefines.set(issue.id, run);
  save(true);
  rerenderResult(issue);

  try {
    const res = await chrome.runtime.sendMessage({
      type: "IMPROVE_TICKET",
      requestId: run.requestId,
      payload: {
        currentTicket: issue.ticket,
        feedback,
        chatHistory: priorHistory,
        screenshots: issue.shots.map((i) => batch.pool[i]).filter(Boolean),
        historyId: issue.historyId
      }
    });
    if (run.cancelled || res?.cancelled) return; // stopped — ignore late replies
    if (res?.ok && res.ticket) {
      rememberTicket(issue);
      issue.previousTicket.chat = priorHistory;
      issue.error = "";
      issue.ticket = res.ticket;
      issue.truncated = !!res.truncated;
      issue.copied = false; // the copy on the clipboard is now out of date
      issue.chat.push({ role: "ai", content: "Ticket updated ✓" });
      showToast(res.truncated
        ? "The AI hit its output limit — the ticket may be cut off. Check the end."
        : `Ticket #${issueNumber(issue.id)} updated`, res.truncated ? "warning" : "success");
    } else {
      issue.chat.push({ role: "ai", content: "Error: " + (res?.error || "Failed") });
      showToast("Refine failed: " + (res?.error || "Failed"), "error", 5000);
    }
  } catch (e) {
    if (run.cancelled) return;
    issue.chat.push({ role: "ai", content: "Error: " + e.message });
    showToast("Refine failed: " + e.message, "error", 5000);
  } finally {
    if (activeRefines.get(issue.id) === run) {
      activeRefines.delete(issue.id);
      issue.refinePending = null;
      save(true);
      rerenderResult(issue);
      cardEl(issue)?.querySelector(".refine-input")?.focus();
    }
  }
}

// Stops a running refine the same way the popup does: the ticket is unchanged
// and the unanswered message goes back into the input.
function cancelRefine(issue, { silent = false } = {}) {
  const run = activeRefines.get(issue.id);
  if (!run || run.cancelled) return;
  run.cancelled = true;
  chrome.runtime.sendMessage({ type: "CANCEL_REQUEST", requestId: run.requestId }).catch(() => {});
  activeRefines.delete(issue.id);
  issue.refinePending = null;
  if (!silent) {
    const last = issue.chat[issue.chat.length - 1];
    if (last && last.role === "user" && last.content === run.feedback) issue.chat.pop();
    if (!issue.refineDraft) issue.refineDraft = run.feedback;
    showToast("Refining cancelled — ticket unchanged", "info");
  }
  save(true);
  rerenderResult(issue);
}

function cancelAllRefines() {
  for (const issue of batch.issues) if (activeRefines.has(issue.id)) cancelRefine(issue, { silent: true });
}

// Dictation into one ticket's feedback box (one at a time on this page).
let refineDictation = null;
let refineDictTarget = null;
let refineDictBase = "";

async function toggleRefineDictation(issue) {
  if (!refineDictation) {
    const { bugReporterSettings: st } = await chrome.storage.local.get("bugReporterSettings");
    refineDictation = createDictation({
      lang: st?.voiceLanguage || "en-US",
      onText: (transcript) => {
        const target = batch.issues.find((x) => x.id === refineDictTarget);
        if (!target) return;
        target.refineDraft = [refineDictBase.trim(), transcript].filter(Boolean).join(" ");
        const box = cardEl(target)?.querySelector(".refine-input");
        if (box) { box.value = target.refineDraft; box.scrollTop = box.scrollHeight; }
        save();
      },
      onState: () => {
        const target = batch.issues.find((x) => x.id === refineDictTarget);
        if (target) rerenderResult(target);
      },
      onError: (message) => showToast(message, "error", 6000)
    });
  }
  const sameTarget = refineDictTarget === issue.id;
  if (refineDictation.isListening) {
    refineDictation.stop();
    if (sameTarget) return;
  }
  stopDictation(); // the Describe step's dictation, if somehow still running
  const previous = batch.issues.find((x) => x.id === refineDictTarget);
  refineDictTarget = issue.id;
  if (previous && previous !== issue) rerenderResult(previous);
  refineDictBase = cardEl(issue)?.querySelector(".refine-input")?.value || issue.refineDraft || "";
  await refineDictation.start();
}

function stopRefineDictation() {
  if (refineDictation?.isListening) refineDictation.stop();
}

function rerenderResult(issue) {
  if (batch.phase !== "results") return;
  const old = document.querySelector(`.result[data-id="${issue.id}"]`);
  const fresh = buildResultCard(issue);
  if (old) old.replaceWith(fresh); else $("result-list").appendChild(fresh);
  updateProgress();
}

function updateProgress() {
  const all = batch.issues.filter((i) => i.status !== "pending");
  const n = (s) => all.filter((i) => i.status === s).length;
  const working = n("queued") + n("generating");
  const parts = [`${n("done")} of ${all.length} ready`];
  if (n("failed")) parts.push(`${n("failed")} failed`);
  if (n("cancelled")) parts.push(`${n("cancelled")} cancelled`);
  const text = parts.join(" · ");
  if ($("progress").textContent !== text) $("progress").textContent = text; // a status region: announce changes once
  $("btn-cancel").hidden = !working;
  $("btn-copy-all").disabled = !n("done");
  $("btn-export-csv").disabled = !n("done");
  $("btn-back-review").disabled = !!working || activeRefines.size > 0;
  renderSteps();
  updateTitle();
}

// ── Pool ──────────────────────────────────────────────────────────────────────
async function addPoolImages(files) {
  const room = MAX_POOL - batch.pool.length;
  if (room <= 0) { showToast(`Up to ${MAX_POOL} screenshots per batch`, "warning"); return; }
  const images = files.filter((f) => f.type.startsWith("image/"));
  if (images.length > room) showToast(`Only ${room} more screenshot(s) fit — added the first ${room}`, "warning");
  for (const file of images.slice(0, room)) {
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      batch.pool.push(await toPngDataUrl(dataUrl));
    } catch (e) {
      showToast("Couldn't read one of the images", "error");
    }
  }
  save();
  renderAll();
}

function removePoolImage(index) {
  const [image] = batch.pool.splice(index, 1);
  const attachedTo = batch.issues.filter((i) => i.shots.includes(index));
  // Keep every issue's attachments pointing at the same images.
  for (const issue of batch.issues) {
    issue.shots = issue.shots.filter((i) => i !== index).map((i) => (i > index ? i - 1 : i));
  }
  save();
  renderAll();
  const left = document.querySelectorAll("#pool .del");
  (left[Math.min(index, left.length - 1)] || $("btn-pool-add")).focus();

  const n = attachedTo.length;
  offerUndo(`Screenshot #${index + 1} removed${n ? `, also from ${n} issue${n === 1 ? "" : "s"}` : ""}`, () => {
    batch.pool.splice(index, 0, image);
    for (const issue of batch.issues) {
      issue.shots = issue.shots.map((i) => (i >= index ? i + 1 : i));
      if (attachedTo.includes(issue)) issue.shots = [...issue.shots, index].sort((a, b) => a - b);
    }
    save();
    renderAll();
    document.querySelectorAll("#pool .pool-open")[index]?.focus();
  });
}

// ── Splitting ─────────────────────────────────────────────────────────────────
async function confirmReplaceIssues() {
  if (!batch.issues.length) return true;
  return confirm("Replace the issues you already reviewed with a fresh split of this text?");
}

let splitRun = null; // { requestId, cancelled } while the AI is splitting

// While splitting, the text is locked (it's already been sent) and the button stops it.
function updateSplitUI() {
  const running = !!splitRun;
  const btn = $("btn-split-ai");
  btn.textContent = running ? "■ Stop splitting" : "✨ Split with AI";
  btn.classList.toggle("btn-primary", !running);
  btn.classList.toggle("btn-danger", running);
  btn.disabled = !running && !hasApiKey;
  $("btn-split-lines").disabled = running;
  $("btn-dictate").disabled = running;
  $("raw-text").readOnly = running || !!dictation?.isListening;
  $("split-status").textContent = running ? "Finding the separate issues…" : "";
  renderSteps();
  updateTitle();
}

function cancelSplit() {
  if (!splitRun) return;
  splitRun.cancelled = true;
  chrome.runtime.sendMessage({ type: "CANCEL_REQUEST", requestId: splitRun.requestId }).catch(() => {});
  splitRun = null;
  updateSplitUI();
  showToast("Splitting stopped. Your text is unchanged.", "info");
}

async function splitWithAI() {
  const text = $("raw-text").value.trim();
  if (!text) { showToast("Paste or type some issues first", "warning"); return; }
  if (!(await confirmReplaceIssues())) return;
  const run = { requestId: `split-${Date.now().toString(36)}`, cancelled: false };
  splitRun = run;
  updateSplitUI();
  try {
    const res = await chrome.runtime.sendMessage({ type: "SPLIT_ISSUES", requestId: run.requestId, text, spoken: !!batch.rawTextSpoken });
    if (run.cancelled || res?.cancelled) return; // stopped: ignore a late reply
    if (!res?.ok) throw new Error(res?.error || "Unknown error");
    const issues = res.issues.map((x) => newIssue(x));
    // duplicateOf comes back as a 1-based position; store the issue id instead.
    res.issues.forEach((x, i) => {
      if (x.duplicateOf) issues[i].duplicateOf = issues[x.duplicateOf - 1]?.id || null;
    });
    splitRun = null;
    setIssues(issues);
    const dups = issues.filter((i) => i.duplicateOf).length;
    showToast(`Found ${issues.length} issue${issues.length === 1 ? "" : "s"}${dups ? ` (${dups} possible duplicate${dups === 1 ? "" : "s"})` : ""}`, "success");
  } catch (e) {
    if (!run.cancelled) showToast("Split failed: " + e.message, "error", 5000);
  } finally {
    if (splitRun === run) splitRun = null;
    updateSplitUI();
  }
}

async function splitByLine() {
  const lines = $("raw-text").value.split("\n")
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter(Boolean);
  if (!lines.length) { showToast("Paste or type some issues first", "warning"); return; }
  if (!(await confirmReplaceIssues())) return;
  if (lines.length > TicketUtils.MAX_BATCH_ISSUES) {
    showToast(`Only the first ${TicketUtils.MAX_BATCH_ISSUES} lines were used`, "warning");
  }
  setIssues(lines.slice(0, TicketUtils.MAX_BATCH_ISSUES).map((title) => newIssue({ title })));
}

function setIssues(issues) {
  dismissUndo();
  batch.issues = issues;
  setPhase("review");
}

function mergeInto(issue, target) {
  if (!target || target === issue) return;
  const index = batch.issues.indexOf(issue);
  const { details, shots, component, severity, status } = target;
  const duplicates = batch.issues.filter((x) => x.duplicateOf === issue.id);

  target.details = [target.details || target.title, `${issue.title}${issue.details ? "\n" + issue.details : ""}`]
    .filter(Boolean).join("\n\n");
  target.shots = [...new Set([...target.shots, ...issue.shots])].sort((a, b) => a - b);
  target.component = target.component || issue.component;
  // Two reports of one bug: keep the more serious rating.
  target.severity = SEVERITIES.find((s) => s === target.severity || s === issue.severity) || "";
  markEdited(target); // its ticket, if any, doesn't cover the added text
  batch.issues = batch.issues.filter((x) => x.id !== issue.id);
  duplicates.forEach((x) => { x.duplicateOf = x === target ? null : target.id; });
  const merged = target.details;
  save();
  renderIssues();
  focusIssue(batch.issues.indexOf(target));
  offerUndo(`Merged into #${issueNumber(target.id)}`, () => {
    // Text typed into the merged issue since then is kept.
    if (target.details === merged) Object.assign(target, { details, shots, component, severity, status });
    batch.issues.splice(index, 0, issue);
    duplicates.forEach((x) => { x.duplicateOf = issue.id; });
    save();
    renderAll();
    if (batch.phase === "review") focusIssue(index);
  });
}

// ── Generation ────────────────────────────────────────────────────────────────
async function ensureEnvironment() {
  if (batch.env) return batch.env;
  batch.env = await getPageEnvironment(batch.target.tabId || undefined);
  save();
  return batch.env;
}

function queue(issues) {
  for (const issue of issues) Object.assign(issue, { status: "queued", error: "", editDraft: null });
  if (batch.phase !== "results") {
    setPhase("results");
  } else {
    save(true);
    issues.forEach(rerenderResult);
    cardEl(issues[0])?.focus({ preventScroll: true });
  }
  pump();
}

// Ends a run that produced no ticket. A regenerated ticket falls back to the
// version it already had.
function settle(issue, status, error = "") {
  if (issue.keepTicket && issue.ticket) {
    issue.status = "done";
    issue.error = status === "failed" ? `Couldn't regenerate: ${error} Your earlier ticket is unchanged.` : "";
  } else {
    issue.status = status;
    issue.error = error;
  }
  issue.keepTicket = false;
}

function pump() {
  while (activeJobs.size < CONCURRENCY) {
    const next = batch.issues.find((i) => i.status === "queued");
    if (!next) break;
    runIssue(next);
  }
  if (!activeJobs.size && !batch.issues.some((i) => i.status === "queued")) save(true);
}

async function runIssue(issue) {
  const jobId = `${issue.id}-${Date.now()}`;
  activeJobs.add(jobId);
  issue.status = "generating";
  issue.jobId = jobId;
  rerenderResult(issue);

  try {
    const env = await ensureEnvironment();
    const shots = issue.shots.map((i) => batch.pool[i]).filter(Boolean);
    const ownPage = issue.pageUrl && issue.pageUrl !== batch.target.pageUrl;
    const component = issueField(issue, "component");
    const severity = issueField(issue, "severity");
    const note = TicketUtils.issueToNote({ ...issue, component, severity });
    const res = await chrome.runtime.sendMessage({
      type: "GENERATE_BATCH_TICKET",
      jobId,
      payload: {
        screenshots: shots,
        audioNote: note,
        pageUrl: ownPage ? issue.pageUrl : batch.target.pageUrl,
        pageTitle: ownPage ? "" : batch.target.pageTitle,
        screenInfo: env.screenInfo,
        browserInfo: env.browser,
        osInfo: env.os
      },
      history: {
        note,
        component,
        severity,
        screenshotCount: shots.length,
        thumbnail: await makeThumbnail(shots[0])
      }
    });
    if (issue.jobId !== jobId) return; // cancelled and re-queued meanwhile
    if (res?.ok) {
      if (issue.ticket) rememberTicket(issue);
      Object.assign(issue, { status: "done", keepTicket: false, ticket: res.ticket, truncated: !!res.truncated, historyId: res.historyId || null, copied: false, error: "", chat: [], refinePending: null });
      if (res.milestone) showPendingMilestone($("milestone-slot"));
    } else if (res?.cancelled) {
      settle(issue, "cancelled");
    } else {
      settle(issue, "failed", res?.error || "No response from the extension. Try again.");
    }
  } catch (e) {
    if (issue.jobId === jobId) settle(issue, "failed", e.message);
  } finally {
    activeJobs.delete(jobId);
    save();
    rerenderResult(issue);
    pump();
  }
}

function cancelRemaining() {
  for (const issue of batch.issues) {
    if (issue.status === "queued") settle(issue, "cancelled");
  }
  chrome.runtime.sendMessage({ type: "CANCEL_BATCH" }).catch(() => {});
  save(true);
  renderResults();
}

// ── Copy / export ─────────────────────────────────────────────────────────────
function markCopied(issues) {
  for (const issue of issues) {
    issue.copied = true;
    if (issue.historyId) chrome.runtime.sendMessage({ type: "HISTORY_MARK_COPIED", id: issue.historyId }).catch(() => {});
  }
  save();
}

async function copyOne(issue) {
  const shots = issue.shots.map((i) => batch.pool[i]).filter(Boolean);
  const image = await screenshotsToClipboardImage(shots);
  const { withImage } = await copyTicketRich({ text: issue.ticket, image });
  markCopied([issue]);
  rerenderResult(issue);
  showToast(withImage ? "Ticket and screenshot copied" : "Ticket copied", "success");
}

async function copyAll() {
  commitOpenEdits();
  const done = batch.issues.filter((i) => i.status === "done");
  if (!done.length) return;
  const text = TicketUtils.joinTickets(done.map((i) => i.ticket));
  await copyTicketRich({ text });
  markCopied(done);
  renderResults();
  showToast(`${done.length} tickets copied (screenshots aren't included — use Copy on each ticket for those)`, "success", 4500);
}

function exportCsv() {
  commitOpenEdits();
  const done = batch.issues.filter((i) => i.status === "done");
  if (!done.length) return;
  const rows = done.map((i) => ({
    summary: TicketUtils.extractSummary(i.ticket) || i.title,
    description: i.ticket,
    pageUrl: i.pageUrl || batch.target.pageUrl,
    component: issueField(i, "component"),
    severity: issueField(i, "severity")
  }));
  const csv = TicketUtils.toCsv(rows, [
    { key: "summary", header: "Summary" },
    { key: "description", header: "Description" },
    { key: "pageUrl", header: "Page URL" },
    { key: "component", header: "Component" },
    { key: "severity", header: "Severity" }
  ]);
  downloadCsv(`bug-batch-${new Date().toISOString().slice(0, 10)}.csv`, csv);
  markCopied(done);
  renderResults();
}

async function startNewBatch() {
  if (batch.issues.some((i) => i.status === "done" && !i.copied) &&
      !confirm("Some tickets haven't been copied or exported. They're still in Insights & history. Start a new batch?")) {
    return;
  }
  dismissUndo();
  if (activeJobs.size) cancelRemaining();
  cancelAllRefines();
  stopRefineDictation();
  const r = await chrome.storage.local.get([LAUNCH_KEY, SESSION_KEY]);
  batch = newBatch(r[LAUNCH_KEY], r[SESSION_KEY]?.screenshots || []);
  $("raw-text").value = "";
  setPhase("input");
}

// ── Dictation ─────────────────────────────────────────────────────────────────
// Runs in this page (not in a website), so the mic permission is BugReporter's.
// Each session starts a new "- " item; saying "next bug" starts another.
let dictation = null;
let dictationBase = "";
let dictationTimer = null;

async function getDictation() {
  if (dictation) return dictation;
  const { bugReporterSettings: s } = await chrome.storage.local.get("bugReporterSettings");
  dictation = createDictation({
    lang: s?.voiceLanguage || "en-US",
    onText: (transcript) => {
      const ta = $("raw-text");
      ta.value = TicketUtils.mergeDictation(dictationBase, transcript);
      ta.scrollTop = ta.scrollHeight;
      batch.rawText = ta.value;
      if (transcript) batch.rawTextSpoken = true;
      save();
    },
    onState: (on) => setDictatingUI(on),
    onError: (message) => { setDictatingUI(false); showToast(message, "error", 6000); }
  });
  return dictation;
}

function setDictatingUI(on) {
  const ta = $("raw-text");
  const btn = $("btn-dictate");
  ta.readOnly = on || !!splitRun;
  ta.classList.toggle("dictating", on);
  btn.setAttribute("aria-pressed", String(on));
  btn.textContent = on ? "■ Stop" : "🎙 Dictate";
  btn.title = on ? "Stop dictating" : "Dictate your issues. Say “next bug” between them";
  $("dictate-status").hidden = !on;
  clearInterval(dictationTimer);
  if (on) {
    const started = Date.now();
    const tick = () => {
      const sec = Math.floor((Date.now() - started) / 1000);
      $("dictate-text").textContent = `Listening… ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
    };
    tick();
    dictationTimer = setInterval(tick, 1000);
  }
}

async function toggleDictation() {
  const d = await getDictation();
  if (d.isListening) { d.stop(); return; }
  dictationBase = $("raw-text").value;
  await d.start();
}

// Splitting or leaving the step ends dictation, so late words can't land in
// text that has already been split.
function stopDictation() {
  if (dictation?.isListening) dictation.stop();
}

// ── Events ────────────────────────────────────────────────────────────────────
$("raw-text").addEventListener("input", (e) => {
  batch.rawText = e.target.value;
  if (!batch.rawText.trim()) batch.rawTextSpoken = false;
  save();
});
$("btn-dictate").addEventListener("click", toggleDictation);
$("btn-split-ai").addEventListener("click", () => { stopDictation(); if (splitRun) cancelSplit(); else splitWithAI(); });
$("btn-split-lines").addEventListener("click", () => { stopDictation(); splitByLine(); });
$("btn-back-input").addEventListener("click", () => setPhase("input"));
$("btn-to-review").addEventListener("click", () => setPhase("review"));
PHASES.forEach((name) => $(`step-${name}`).addEventListener("click", () => { if (name !== batch.phase && canOpen(name)) setPhase(name); }));
$("btn-add-issue").addEventListener("click", () => {
  if (batch.issues.length >= TicketUtils.MAX_BATCH_ISSUES) {
    showToast(`Up to ${TicketUtils.MAX_BATCH_ISSUES} issues per batch`, "warning");
    return;
  }
  batch.issues.push(newIssue());
  save();
  renderIssues();
  document.querySelector(".issue:last-child .issue-title")?.focus();
});
$("btn-generate").addEventListener("click", () => {
  const sel = selectedIssues();
  if (!sel.length) return;
  const badUrl = sel.find((i) => TicketUtils.normalizePageUrl(i.pageUrl) === null);
  if (badUrl) {
    const field = $(`page-${badUrl.id}`);
    field.dispatchEvent(new Event("change")); // shows the message under the field
    field.scrollIntoView({ block: "center" });
    field.focus({ preventScroll: true });
    showToast(`The page address of issue #${issueNumber(badUrl.id)} isn't valid`, "error", 5000);
    return;
  }
  sel.forEach((i) => { i.pageUrl = TicketUtils.normalizePageUrl(i.pageUrl); });
  // Deselected issues drop out of the results; finished ones aren't paid for twice.
  for (const issue of batch.issues) if (!sel.includes(issue)) issue.status = "pending";
  queue(sel.filter((i) => i.status !== "done"));
});
$("btn-back-review").addEventListener("click", () => setPhase("review"));
$("btn-cancel").addEventListener("click", cancelRemaining);
$("btn-copy-all").addEventListener("click", copyAll);
$("btn-export-csv").addEventListener("click", exportCsv);
$("btn-new-batch").addEventListener("click", startNewBatch);
$("btn-pool-copy-all").innerHTML = `${icons.copy}<span>Copy all</span>`;
$("btn-pool-copy-all").addEventListener("click", () => runCopy($("btn-pool-copy-all"), async () => {
  await copyPng(await createCompositeImage(batch.pool));
  showToast(`${batch.pool.length} screenshots copied as one image`, "success");
}));
$("btn-pool-add").addEventListener("click", () => $("pool-upload").click());
$("pool-upload").addEventListener("change", (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = "";
  addPoolImages(files);
});
document.addEventListener("paste", (e) => {
  if (batch.phase === "results") return;
  const files = Array.from(e.clipboardData?.files || []).filter((f) => f.type.startsWith("image/"));
  if (!files.length) return;
  e.preventDefault();
  addPoolImages(files);
});
window.addEventListener("beforeunload", (e) => {
  if (activeJobs.size || activeRefines.size) { e.preventDefault(); e.returnValue = ""; }
});

init();
