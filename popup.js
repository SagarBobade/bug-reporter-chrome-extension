// popup.js — BugReporter extension popup controller

// ── Icon Replacement on Load ─────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  // Replace emoji with SVG icons throughout the UI
  const iconReplacements = {
    '🪲': icons.alert,          // Bug icon in logo
    '🖼️': icons.image,           // Upload image
    '🎞️': icons.film,            // GIF recording
    '📸': icons.camera,          // Camera icon
    '✏️': icons.pencil,          // Pencil/edit icon
    '🎬': icons.video,           // Video icon
    '🎙️': icons.mic,             // Microphone icon
    '✨': icons.sparkles,        // Sparkles/generate icon
    '⚙️': icons.settings,        // Settings icon
    '⬇': icons.download,        // Download icon
    '↺': icons.redo,            // Redo/regenerate icon
    '⎘': icons.copy,            // Copy icon
  };

  // Function to recursively replace emoji in text nodes
  function replaceEmoji(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      let text = node.textContent;
      let replaced = false;
      for (const [emoji, svg] of Object.entries(iconReplacements)) {
        if (text.includes(emoji)) {
          replaced = true;
          break;
        }
      }
      if (replaced && node.parentNode) {
        // Escape first: the text may come from the user (chat, notes) and must never
        // be parsed as HTML. Only the known SVG strings are inserted as markup.
        let html = TicketUtils.escapeHtml(node.textContent);
        for (const [emoji, svg] of Object.entries(iconReplacements)) {
          html = html.split(emoji).join(svg);
        }
        const span = document.createElement('span');
        span.innerHTML = html;
        node.parentNode.replaceChild(span, node);
      }
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      // Skip script and style tags
      if (node.tagName !== 'SCRIPT' && node.tagName !== 'STYLE') {
        Array.from(node.childNodes).forEach(replaceEmoji);
      }
    }
  }

  // Replace emoji after a short delay to ensure DOM is fully loaded
  setTimeout(() => {
    replaceEmoji(document.body);
    // Buttons rewrite their own innerHTML later (e.g. "Generating…" → "Generate
    // Ticket"), which brings the raw emoji back. Keep swapping on every change.
    // Text areas/inputs are skipped: their content is a value, not child nodes.
    new MutationObserver((mutations) => {
      for (const m of mutations) {
        m.addedNodes.forEach((n) => {
          if (n.nodeType === Node.ELEMENT_NODE && n.closest && n.closest('textarea, .chat-history')) return;
          if (n.nodeType === Node.TEXT_NODE && n.parentElement && n.parentElement.closest('textarea, .chat-history')) return;
          replaceEmoji(n);
        });
      }
    }).observe(document.body, { childList: true, subtree: true });
  }, 10);
});

// ── Header subtitle fit ──────────────────────────────────────────────────────
// "TICKET GENERATOR" shrinks (font size and letter spacing together, 0.5px steps)
// until it fits the space the badge and header buttons leave. Below the minimum
// size the CSS ellipsis takes over. Re-fits when the header resizes or the badge
// text changes ("add key" ↔ "connected").
const SUBTITLE_MAX_PX = 10;
const SUBTITLE_MIN_PX = 7;
const SUBTITLE_SPACING_PX = 0.5; // letter-spacing at full size

function fitHeaderSubtitle() {
  const el = document.getElementById("header-subtitle");
  if (!el) return;
  let size = SUBTITLE_MAX_PX;
  const apply = () => {
    el.style.fontSize = `${size}px`;
    el.style.letterSpacing = `${(SUBTITLE_SPACING_PX * size / SUBTITLE_MAX_PX).toFixed(2)}px`;
  };
  apply();
  while (el.scrollWidth > el.clientWidth + 0.5 && size > SUBTITLE_MIN_PX) {
    size = Math.max(SUBTITLE_MIN_PX, size - 0.5);
    apply();
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const header = document.querySelector(".header");
  const badge = document.getElementById("auth-badge");
  let queued = false;
  // One fit per frame. Observing the whole header (not the subtitle) means our
  // own font-size changes can't trigger another observation.
  const schedule = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; fitHeaderSubtitle(); });
  };
  if (header && "ResizeObserver" in window) new ResizeObserver(schedule).observe(header);
  if (badge) new MutationObserver(schedule).observe(badge, { childList: true, characterData: true, subtree: true, attributes: true });
  document.fonts?.ready.then(schedule);
  schedule();
});

// ── State ────────────────────────────────────────────────────────────────────
const state = {
  screenshots: [],
  pageUrl: "",
  pageTitle: "",
  isAuthenticated: false,
  keyMissing: false, // Set once the background confirms there's no API key
  isLoading: false, // A ticket is being generated
  previousTicket: null, // { ticket, historyId, chatHistory } replaced by a redo or refine
  recognition: null,
  isListening: false,
  hasRestoredResult: false,
  enabledFields: ["component", "severity"], // Default enabled
  currentGenerationId: null, // Track ongoing generation
  chatHistory: [], // Chat history with AI
  videoBlobUrl: null, // Blob URL for video download (video NOT sent to AI)
  videoExtension: "webm", // File extension matching the recorded video's actual codec
  videoRecordingEnabled: false, // Setting: whether video recording is enabled
  isTranscriptUpdate: false, // Flag to distinguish transcript vs user edits
  gifBlobUrl: null, // Blob URL for GIF download (GIF NOT sent to AI)
  historyId: null, // History entry of the ticket on screen (refine/copy update it)
  micTarget: "note", // "note" (description) or "chat" (Refine with AI) while recording
};

const MAX_SCREENSHOTS = 6;
const STORAGE_KEY = "bugReporterSession";

// ── DOM refs ─────────────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);
const authBadge      = $("auth-badge");
const btnCapture     = $("btn-capture");
const btnAnnotate    = $("btn-annotate");
const btnUpload      = $("btn-upload");
const uploadInput    = $("upload-input");
const btnMic         = $("btn-mic");
const micTimer       = $("mic-timer");
const btnGenerate    = $("btn-generate");
const btnCopy        = $("btn-copy");
const btnRegen       = $("btn-regen");
const btnReset       = $("btn-reset");
const noteInput      = $("note-input");
const fieldComp      = $("field-component");
const fieldSev       = $("field-severity");
const screenshotGrid = $("screenshot-grid");
const shotCount      = $("shot-count");
const btnClearAll    = $("btn-clear-all");
const loadingBar     = $("loading-bar");
const loadingText    = $("loading-text");
const btnCancelGenerate = $("btn-cancel-generate");
const errorBox       = $("error-box");
const capturePanel   = $("capture-panel");
const resultPanel    = $("result-panel");
const resultTextarea = $("result-textarea");
const pageMeta       = $("page-meta");
const inputEditSection = $("input-edit-section");
const inputEditToggle  = $("input-edit-toggle");
const inputEditBody    = $("input-edit-body");
const editNote         = $("edit-note");
const editComponent    = $("edit-component");
const editSeverity     = $("edit-severity");
const btnRegenEdit     = $("btn-regenerate-edit");
const chatSection      = $("chat-section");
const chatHistory      = $("chat-history");
const chatInput        = $("chat-input");
const btnImprove       = $("btn-improve");
const videoSection     = $("video-section");
const btnRecord        = $("btn-record");
const resultVideo      = $("result-video");
const resultVideoPlayer = $("result-video-player");
const btnResultDownloadVideo = $("btn-result-download-video");
const btnResultDeleteVideo = $("btn-result-delete-video");
const btnGif           = $("btn-gif");
const infoVideo        = $("info-video");
const infoGif          = $("info-gif");

// The "ⓘ" hints live inside the record buttons so the tooltip shows on hover without
// extra layout — but that means a click on the icon itself would otherwise bubble up
// and start a recording. Swallow it here so it's purely informational.
[infoVideo, infoGif].forEach((el) => {
  if (!el) return;
  el.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
});

// ── Refine note with AI ──────────────────────────────────────────────────────
// Rewrites the description (grammar, dictation errors, structure) before generation.
// Sits under the mic; shown once the note has text and not while dictating (the
// mic timer uses that spot). After a refine both versions are kept and the button
// toggles between them, until the note is edited — then the edit is the new text.
const btnRefineNote = $("btn-refine-note");
const REFINE_TITLES = {
  idle:     "Refine with AI — fixes grammar & dictation errors and organises your description",
  loading:  "Refining…",
  refined:  "View original text",
  original: "Switch back to refined text",
};
const refineVersions = { original: null, refined: null, showing: null }; // showing: "original" | "refined" | null

function setRefineButton(mode) {
  btnRefineNote.classList.toggle("loading", mode === "loading");
  btnRefineNote.classList.toggle("toggled", mode === "refined" || mode === "original");
  btnRefineNote.disabled = mode === "loading";
  btnRefineNote.innerHTML = mode === "refined" ? icons.undo : mode === "original" ? icons.redo : icons.sparkles;
  btnRefineNote.dataset.tooltip = REFINE_TITLES[mode];
  // Clicked while hovered: refresh the open tooltip with the new action
  if (btnRefineNote.matches(":hover")) showFloatingTooltip(btnRefineNote);
}

function updateRefineVisibility() {
  const show = noteInput.value.trim().length > 0 && !state.isListening;
  btnRefineNote.style.display = show ? "flex" : "none";
  if (!show) floatingTooltip.classList.remove("visible");
}

// Called from syncNoteInput(): any change other than our own toggle (typing,
// clear, dictation, reset) drops the stored versions.
function dropStaleRefineVersions() {
  const { showing } = refineVersions;
  if (showing && noteInput.value !== refineVersions[showing]) {
    refineVersions.original = refineVersions.refined = refineVersions.showing = null;
    setRefineButton("idle");
  }
  updateRefineVisibility();
}

function showRefineVersion(which) {
  refineVersions.showing = which;
  noteInput.value = refineVersions[which];
  syncNoteInput();
  updateSteps();
  updateGenerateBtn();
  saveSession();
  setRefineButton(which);
}

// ── Cancellable refine requests ──────────────────────────────────────────────
let activeNoteRefine = null;   // { requestId, cancelled } while ✨ refine runs
let activeChatRefine = null;   // { requestId, cancelled, feedback } while the chat refine runs

function newRequestId(kind) {
  return `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// Loading state of the ✨ refine: spinner on the button, read-only description,
// and the "Refining description… ✕ Cancel" row under it.
function setNoteRefining(on) {
  if (on) setRefineButton("loading");
  noteInput.readOnly = on;
  noteInput.classList.toggle("refining", on);
  $("refine-status").hidden = !on;
}

// ── Reference media for AI refinement ────────────────────────────────────────
// Screenshots plus a few frames sampled from the GIF and video recordings, so the
// AI can check the description against what was actually on screen. Frames are
// JPEG, at most 1280px wide. Any media that can't be read is skipped, never fatal.
const MAX_REFERENCE_IMAGES = 10;
const FRAMES_PER_RECORDING = 3;
const FRAME_MAX_WIDTH = 1280;

function frameToDataUrl(source, width, height) {
  const scale = Math.min(1, FRAME_MAX_WIDTH / width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.85);
}

// Resolves on the first of `events`, or rejects after `ms`.
function waitForEvent(target, events, ms = 5000) {
  return new Promise((resolve, reject) => {
    const done = (fn, arg) => {
      clearTimeout(timer);
      events.forEach((ev) => target.removeEventListener(ev, onEvent));
      target.removeEventListener("error", onError);
      fn(arg);
    };
    const onEvent = (e) => done(resolve, e);
    const onError = () => done(reject, new Error("media error"));
    const timer = setTimeout(() => done(reject, new Error("timed out")), ms);
    events.forEach((ev) => target.addEventListener(ev, onEvent));
    target.addEventListener("error", onError);
  });
}

async function extractGifFrames(blobUrl, count = FRAMES_PER_RECORDING) {
  if (!blobUrl || typeof ImageDecoder === "undefined") return [];
  const data = await (await fetch(blobUrl)).arrayBuffer();
  const decoder = new ImageDecoder({ data, type: "image/gif" });
  try {
    await decoder.tracks.ready;
    await decoder.completed; // frameCount is only final once the whole file is parsed
    const total = decoder.tracks.selectedTrack?.frameCount || 0;
    const frames = [];
    for (const frameIndex of TicketUtils.sampleFrameIndices(total, count)) {
      const { image } = await decoder.decode({ frameIndex });
      try {
        frames.push({
          src: frameToDataUrl(image, image.displayWidth, image.displayHeight),
          time: Math.round((image.timestamp || 0) / 100000) / 10 // µs → s, 1 decimal
        });
      } finally {
        image.close();
      }
    }
    return frames;
  } finally {
    decoder.close();
  }
}

async function extractVideoFrames(blobUrl, count = FRAMES_PER_RECORDING) {
  if (!blobUrl) return [];
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  video.src = blobUrl;
  try {
    await waitForEvent(video, ["loadeddata"]);
    let duration = video.duration;
    if (!Number.isFinite(duration)) {
      // MediaRecorder WebM files have no duration until the end is seeked to.
      video.currentTime = 1e7;
      await waitForEvent(video, ["seeked", "durationchange"]).catch(() => {});
      duration = video.duration;
    }
    const frames = [];
    for (const time of TicketUtils.sampleTimes(duration, count)) {
      video.currentTime = time;
      await waitForEvent(video, ["seeked"]);
      frames.push({ src: frameToDataUrl(video, video.videoWidth, video.videoHeight), time });
    }
    return frames;
  } finally {
    video.removeAttribute("src");
    video.load();
  }
}

async function collectReferenceMedia() {
  const safely = (p, what) => p.catch((e) => { console.warn(`BugReporter: skipped ${what} frames:`, e); return []; });
  const [gifFrames, videoFrames] = await Promise.all([
    safely(extractGifFrames(state.gifBlobUrl), "GIF"),
    safely(extractVideoFrames(state.videoBlobUrl), "video")
  ]);
  return TicketUtils.combineReferenceImages({
    screenshots: state.screenshots,
    gifFrames,
    videoFrames,
    max: MAX_REFERENCE_IMAGES
  });
}

btnRefineNote.addEventListener("click", async () => {
  if (refineVersions.showing) {
    showRefineVersion(refineVersions.showing === "refined" ? "original" : "refined");
    return;
  }

  const original = noteInput.value.trim();
  if (!original) return;
  if (state.isListening) {
    showToast("Stop the voice note before refining", "warning");
    return;
  }
  if (!state.isAuthenticated) {
    showToast("Add an API key in Settings first", "error");
    return;
  }

  flushNoteTyping();
  const run = { requestId: newRequestId("refine"), cancelled: false };
  activeNoteRefine = run;
  setNoteRefining(true);
  try {
    const media = await collectReferenceMedia();
    if (run.cancelled) return; // stopped while frames were being sampled
    const res = await chrome.runtime.sendMessage({
      type: "REFINE_NOTE",
      requestId: run.requestId,
      payload: { note: original, images: media.images, imageLabels: media.labels }
    });
    if (run.cancelled || res?.cancelled) return; // late reply after Cancel — ignore
    if (!res?.ok) throw new Error(res?.error || "Unknown error");
    refineVersions.original = noteInput.value;
    refineVersions.refined = res.note;
    setNoteRefining(false);
    showRefineVersion("refined");
    showToast("Notes refined — review before generating", "success");
  } catch (e) {
    if (run.cancelled) return;
    setNoteRefining(false);
    setRefineButton("idle");
    showToast("Refine failed: " + e.message, "error", 4000);
  } finally {
    if (activeNoteRefine === run) activeNoteRefine = null;
  }
});

// Same pattern as Generate's "✕ Cancel": stop the request in the background,
// restore the UI at once, and ignore whatever arrives later. The description
// was never changed, so the original text simply stays.
function cancelNoteRefine({ silent = false } = {}) {
  const run = activeNoteRefine;
  if (!run || run.cancelled) return;
  run.cancelled = true;
  chrome.runtime.sendMessage({ type: "CANCEL_REQUEST", requestId: run.requestId }).catch(() => {});
  activeNoteRefine = null;
  setNoteRefining(false);
  setRefineButton("idle");
  if (!silent) showToast("Refining cancelled", "info");
}

$("btn-cancel-refine").addEventListener("click", () => cancelNoteRefine());

// One fixed-position tooltip for all [data-tooltip] icons, kept inside the popup
// viewport: above the icon when it fits, otherwise below, clamped horizontally.
const floatingTooltip = document.createElement("div");
floatingTooltip.className = "floating-tooltip";
document.body.appendChild(floatingTooltip);

function showFloatingTooltip(el) {
  floatingTooltip.textContent = el.dataset.tooltip;
  const margin = 8;
  const gap = 6;
  const icon = el.getBoundingClientRect();
  const tip = floatingTooltip.getBoundingClientRect();
  let top = icon.top - tip.height - gap;
  if (top < margin) top = icon.bottom + gap;
  let left = icon.left + icon.width / 2 - tip.width / 2;
  left = Math.max(margin, Math.min(left, window.innerWidth - tip.width - margin));
  floatingTooltip.style.top = `${top}px`;
  floatingTooltip.style.left = `${left}px`;
  floatingTooltip.classList.add("visible");
}

document.querySelectorAll("[data-tooltip]").forEach((el) => {
  el.addEventListener("mouseenter", () => showFloatingTooltip(el));
  el.addEventListener("mouseleave", () => floatingTooltip.classList.remove("visible"));
});
const resultGif        = $("result-gif");
const resultGifPlayer  = $("result-gif-player");
const btnResultDownloadGif = $("btn-result-download-gif");
const btnResultDeleteGif = $("btn-result-delete-gif");

const noteInputWrap    = $("note-input-wrap");
const btnClearNote     = $("btn-clear-note");
const btnChatMic       = $("btn-chat-mic");

// ── Auto-resize note textarea ────────────────────────────────────────────────
// Grows with its content (typed or dictated) so the full text is visible, up to
// NOTE_MAX_ROWS rows; past that it stops growing and scrolls instead.
const NOTE_MAX_ROWS = 10;

function resizeNoteInput({ scrollToEnd = false } = {}) {
  // Hidden (result panel showing) → scrollHeight is 0; re-run when shown again.
  if (noteInput.offsetParent === null) return;

  const cs = getComputedStyle(noteInput);
  const lineHeight = parseFloat(cs.lineHeight);
  const vertical = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  const borders = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
  const maxHeight = Math.ceil(lineHeight * NOTE_MAX_ROWS + vertical + borders);

  // Collapse first so scrollHeight reflects the content, not the current height
  noteInput.style.height = "auto";
  const contentHeight = noteInput.scrollHeight + borders; // border-box sizing
  noteInput.style.height = Math.min(contentHeight, maxHeight) + "px";
  noteInput.style.overflowY = contentHeight > maxHeight ? "auto" : "hidden";

  // Keep the newest dictated words in view once the box has hit its max size
  if (scrollToEnd) noteInput.scrollTop = noteInput.scrollHeight;
}

// Refreshes everything that depends on the note's text (size + clear button).
function syncNoteInput(opts) {
  dropStaleRefineVersions();
  updateNoteInputClear();
  resizeNoteInput(opts);
}

// ── Typewriter effect for live dictation ─────────────────────────────────────
// Speech recognition delivers text in bursts and keeps revising its newest words.
// Rather than jumping, the note trails the transcript by ~TYPE_LAG_MS and reveals
// it at a speed proportional to how far behind it is: while you talk it flows
// at roughly your speaking pace instead of dashing out each burst then pausing.
// Revisions to words already on screen are swapped in place — never erased and
// retyped — and revisions to words not yet shown are simply never seen.
const TYPE_LAG_MS = 300;        // how far the display trails speech; higher = slower, smoother
const TYPE_MIN_CPS = 40;        // floor so the last few characters don't crawl
const TYPE_FINAL_LAG_MS = 80;   // after Stop: finish the last words quickly…
const TYPE_FINAL_MIN_CPS = 150; // …at this speed or faster
const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const typewriter = {
  target: "",     // latest transcript we're typing towards
  written: null,  // value we last wrote — differs if someone else changed the field
  rafId: null,
  lastTime: 0,    // timestamp of the previous frame
  carry: 0,       // fractional characters owed from previous frames
  lagMs: TYPE_LAG_MS,
  minCps: TYPE_MIN_CPS,
};

function isNoteTyping() {
  return typewriter.rafId !== null;
}

function cancelNoteTyping() {
  if (typewriter.rafId !== null) cancelAnimationFrame(typewriter.rafId);
  typewriter.rafId = null;
  typewriter.written = null;
}

// Writes `text` into the note as a transcript update (not a user edit).
function setNoteFromTranscript(text, { scrollToEnd = true } = {}) {
  state.isTranscriptUpdate = true;
  noteInput.value = text;
  typewriter.written = text;
  syncNoteInput({ scrollToEnd });
  state.isTranscriptUpdate = false;
  updateSteps();
  updateGenerateBtn();
}

// Jump straight to the latest transcript (user edit, etc.).
function flushNoteTyping() {
  if (!isNoteTyping()) return;
  cancelNoteTyping();
  setNoteFromTranscript(typewriter.target);
}

function typeNoteTo(target, { final = false } = {}) {
  typewriter.target = target;
  typewriter.lagMs = final ? TYPE_FINAL_LAG_MS : TYPE_LAG_MS;
  typewriter.minCps = final ? TYPE_FINAL_MIN_CPS : TYPE_MIN_CPS;
  if (prefersReducedMotion) {
    cancelNoteTyping();
    setNoteFromTranscript(target);
    return;
  }
  if (!isNoteTyping()) {
    typewriter.written = noteInput.value;
    typewriter.lastTime = performance.now();
    typewriter.carry = 0;
    typewriter.rafId = requestAnimationFrame(typeNoteFrame);
  }
}

function typeNoteFrame(now) {
  // The field was changed by something else (clear, reset, regenerate) — stop
  // typing so we don't resurrect text the user just removed.
  if (noteInput.value !== typewriter.written) {
    cancelNoteTyping();
    return;
  }

  const current = noteInput.value;
  const target = typewriter.target;
  if (current === target) {
    typewriter.rafId = null; // caught up — wait for the next transcript update
    return;
  }

  const dt = Math.max(0, Math.min(now - typewriter.lastTime, 100)); // clamp tab-switch gaps
  typewriter.lastTime = now;

  // Characters already on screen stay on screen: if the recognizer revised them,
  // show the revised characters at the same length (an in-place word swap).
  const shown = Math.min(current.length, target.length);
  const backlog = target.length - shown;
  const cps = Math.max(typewriter.minCps, backlog / (typewriter.lagMs / 1000));
  typewriter.carry += cps * dt / 1000;
  const add = Math.min(backlog, Math.floor(typewriter.carry));
  typewriter.carry -= add;

  const next = target.slice(0, shown + add);
  if (next !== current) setNoteFromTranscript(next);
  typewriter.rafId = requestAnimationFrame(typeNoteFrame);
}

// Buckets are calibrated against this app's typical range: a single-screenshot
// ticket with a short note lands well under 1,500 tokens; a full 6-screenshot
// report with a long note can approach 3,000+.
function getUsageLevel(total) {
  if (total < 1200) return { level: "low", label: "Low" };
  if (total < 2500) return { level: "medium", label: "Medium" };
  return { level: "high", label: "High" };
}

function formatCompact(n) {
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "k";
  return n.toString();
}

async function getUsageStats() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "GET_USAGE_STATS" }, (response) => {
      resolve(response?.stats || { totalTokens: 0, ticketCount: 0 });
    });
  });
}

async function showTokenUsage(tokenUsage) {
  const tokenUsageEl = $("token-usage");
  if (!tokenUsageEl || !tokenUsage || !tokenUsage.total) return;

  const { level, label } = getUsageLevel(tokenUsage.total);

  const chips = [`<span class="usage-badge usage-${level}">${label}</span>`];
  chips.push(`<span class="stat-chip">${formatCompact(tokenUsage.total)} total</span>`);
  if (tokenUsage.input) chips.push(`<span class="stat-chip">↑${formatCompact(tokenUsage.input)}</span>`);
  if (tokenUsage.output) chips.push(`<span class="stat-chip">↓${formatCompact(tokenUsage.output)}</span>`);

  const rows = [`<div class="token-usage-row">${chips.join("")}</div>`];

  const stats = await getUsageStats();
  if (stats.ticketCount > 0) {
    rows.push(
      `<div class="token-usage-row"><span class="stat-chip">All time: ${formatCompact(stats.totalTokens)} / ${stats.ticketCount} ticket${stats.ticketCount === 1 ? "" : "s"}</span></div>`
    );
  }

  tokenUsageEl.innerHTML = rows.join("");
  tokenUsageEl.style.display = "flex";
}

// Persist session ───────────────────────────────────────────────────────────
function saveSession(includeResult = false, noteOverride = null) {
  const data = {
    screenshots: state.screenshots,
    note:        noteOverride ?? noteInput.value,
    component:   fieldComp.value,
    severity:    fieldSev.value,
  };

  // Keep the generated result whenever it is on screen — this overwrites the whole
  // session, so dropping it here would send the next popup open back to capture.
  const resultVisible = resultPanel.classList.contains("visible") || state.hasRestoredResult;
  if ((includeResult || resultVisible) && resultTextarea.value) {
    data.generatedTicket = resultTextarea.value;
    data.previousTicket = state.previousTicket;
    data.showingResult = true;
    data.chatHistory = state.chatHistory;
    data.historyId = state.historyId;
  }

  chrome.storage.local.set({ [STORAGE_KEY]: data });
}

// Save result separately (called after generation)
function saveResult() {
  chrome.storage.local.get(STORAGE_KEY, (result) => {
    const s = result[STORAGE_KEY] || {};
    s.generatedTicket = resultTextarea.value;
    s.previousTicket = state.previousTicket;
    s.showingResult = true;
    s.screenshots = state.screenshots; // Ensure screenshots are saved with result
    s.chatHistory = state.chatHistory; // Save chat history with ticket
    s.historyId = state.historyId;
    chrome.storage.local.set({ [STORAGE_KEY]: s });
  });
}

async function restoreSession() {
  return new Promise(resolve => {
    chrome.storage.local.get(STORAGE_KEY, (result) => {
      const s = result[STORAGE_KEY];
      if (s) {
        state.screenshots = s.screenshots || [];
        noteInput.value   = s.note      || "";
        fieldComp.value   = s.component || "";
        fieldSev.value    = s.severity  || "Medium";
        state.chatHistory = s.chatHistory || [];
        
        // Video is restored by checkVideoRecording() from its own storage key —
        // a saved blob: URL is dead once the popup that created it has closed.
        // Older versions stored one here and showed the video from it even after
        // the recording was deleted; drop it.
        if ("videoBlobUrl" in s) {
          delete s.videoBlobUrl;
          chrome.storage.local.set({ [STORAGE_KEY]: s });
        }

        // Restore generated result if exists
        if (s.showingResult && s.generatedTicket) {
          state.previousTicket = s.previousTicket || null;
          setTicketText(TicketUtils.stripEmbeddedImages(s.generatedTicket));
          state.historyId = s.historyId || null;
          // We'll show the result panel after init completes
          state.hasRestoredResult = true;
        }
      }
      resolve();
    });
  });
}

function clearSession() {
  chrome.storage.local.remove(STORAGE_KEY);
}

// ── Load settings and configure UI fields ─────────────────────────────────────
async function loadFieldSettings() {
  return new Promise(resolve => {
    chrome.storage.local.get("bugReporterSettings", (result) => {
      const settings = result.bugReporterSettings || {};
      const enabledFields = settings.enabledFields || ["component", "severity"];

      // Show/hide Component field
      const componentGroup = document.querySelector('.context-row .field-group:first-child');
      if (enabledFields.includes("component")) {
        if (componentGroup) componentGroup.style.display = "block";
      } else {
        if (componentGroup) componentGroup.style.display = "none";
        fieldComp.value = ""; // Clear if hidden
      }

      // Show/hide Severity field
      const severityGroup = document.querySelector('.context-row .field-group:last-child');
      if (enabledFields.includes("severity")) {
        if (severityGroup) severityGroup.style.display = "block";
        if (!fieldSev.value) fieldSev.value = "Medium"; // Default to Medium
      } else {
        if (severityGroup) severityGroup.style.display = "none";
        fieldSev.value = "Medium"; // Default when hidden
      }

      // Hide entire context row if both fields are disabled
      const contextRow = document.querySelector('.context-row');
      if (!enabledFields.includes("component") && !enabledFields.includes("severity")) {
        if (contextRow) contextRow.style.display = "none";
      } else {
        if (contextRow) contextRow.style.display = "grid";
      }

      state.enabledFields = enabledFields;

      // Video recording setting
      state.videoRecordingEnabled = settings.videoRecordingEnabled || false;
      if (videoSection) {
        videoSection.style.display = state.videoRecordingEnabled ? "block" : "none";
      }

      resolve(enabledFields);
    });
  });
}

// ── Check Generation Status (for background processing) ─────────────────────
async function checkGenerationStatus() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "CHECK_GENERATION_STATUS" }, (response) => {
      const genState = response?.state;
      if (!genState) {
        resolve();
        return;
      }

      if (genState.isGenerating) {
        // Generation is in progress - show loading UI
        state.currentGenerationId = genState.generationId;
        setLoading(true);
        loadingText.textContent = "Still generating ticket…";
        // Start polling for completion
        startGenerationPolling();
      } else if (genState.ticket) {
        // Generation completed while popup was closed - show result. A ticket that
        // was already there (this was a redo) stays available to restore.
        rememberTicket(genState.ticket);
        setTicketText(genState.ticket);
        state.historyId = genState.historyId || null;
        state.hasRestoredResult = true;
        state.chatHistory = [];
        renderChatHistory();
        saveResult(); // persist it, or the next open won't find it once the state is cleared
        if (genState.tokenUsage) showTokenUsage(genState.tokenUsage);
        // Clear the generation state since we've consumed the result
        chrome.runtime.sendMessage({ type: "CLEAR_GENERATION_STATE" });
        announceTicket(genState.truncated, "Ticket generated while popup was closed!");
      } else if (genState.error) {
        // Generation failed while popup was closed
        showError("Generation failed: " + genState.error);
        chrome.runtime.sendMessage({ type: "CLEAR_GENERATION_STATE" });
      }
      resolve();
    });
  });
}

// Success toast, or a warning when the model hit its output limit mid-ticket.
function announceTicket(truncated, message) {
  if (truncated) {
    showToast("The AI hit its output limit — the ticket may be cut off. Check the end or regenerate.", "warning");
  } else {
    showToast(message, "success");
  }
  // A ticket may just have reached a milestone (50, 100, 250, …).
  showPendingMilestone($("milestone-slot"));
}

// Poll for generation completion
let pollingInterval = null;
function startGenerationPolling() {
  if (pollingInterval) return;
  pollingInterval = setInterval(() => {
    chrome.runtime.sendMessage({ type: "CHECK_GENERATION_STATUS" }, (response) => {
      const genState = response?.state;
      if (!genState || !genState.isGenerating) {
        clearInterval(pollingInterval);
        pollingInterval = null;

        if (genState?.ticket) {
          setLoading(false);
          showResult(genState.ticket, genState.historyId);
          if (genState.tokenUsage) showTokenUsage(genState.tokenUsage);
          announceTicket(genState.truncated, "Ticket generated!");
          chrome.runtime.sendMessage({ type: "CLEAR_GENERATION_STATE" });
        } else if (genState?.error) {
          setLoading(false);
          showError("Generation failed: " + genState.error);
          chrome.runtime.sendMessage({ type: "CLEAR_GENERATION_STATE" });
        } else {
          // No ticket, no error — generation was cancelled or state was cleared elsewhere.
          setLoading(false);
        }
      }
    });
  }, 1000);
}

// Listen for generation complete message from background
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "GENERATION_COMPLETE") {
    if (pollingInterval) {
      clearInterval(pollingInterval);
      pollingInterval = null;
    }
    setLoading(false);
    if (msg.ticket) {
      showResult(msg.ticket, msg.historyId);
      if (msg.tokenUsage) showTokenUsage(msg.tokenUsage);
      announceTicket(msg.truncated, "Ticket generated!");
    } else if (msg.cancelled) {
      // Cancellation already surfaced by the Cancel button handler — nothing more to show.
    } else if (msg.error) {
      showError("Generation failed: " + msg.error);
    }
    chrome.runtime.sendMessage({ type: "CLEAR_GENERATION_STATE" });
  }
});

// ── Check for Annotation Result ─────────────────────────────────────────────
async function checkAnnotationResult() {
  return new Promise((resolve) => {
    chrome.storage.local.get(ANNOTATION_DATA_KEY, (result) => {
      const data = result[ANNOTATION_DATA_KEY];
      if (data && data.completed && data.result) {
        console.log('Annotation result data:', data); // Debug log
        console.log('Current screenshots length:', state.screenshots.length); // Debug log
        
        // Check if this is an edit of existing screenshot
        if (typeof data.editIndex === "number" && data.editIndex >= 0 && data.editIndex < state.screenshots.length) {
          console.log('Replacing screenshot at index:', data.editIndex); // Debug log
          // Replace existing screenshot
          state.screenshots[data.editIndex] = data.result;
          showToast("Screenshot updated!", "success");
          
          // Save session and update UI regardless of source
          saveSession();
          renderGrid();
          updateGenerateBtn();
          
          // If editing from result panel, return to result panel
          if (data.fromResultPanel) {
            displayResultPanel();
          }
        } else {
          console.log('Adding as new screenshot. EditIndex:', data.editIndex, 'Screenshots length:', state.screenshots.length); // Debug log
          // Add as new screenshot only if we have space and it's truly a new capture
          if (state.screenshots.length < MAX_SCREENSHOTS && (data.editIndex === undefined || data.editIndex === null)) {
            state.screenshots.push(data.result);
            showToast("Annotated screenshot added!", "success");
            saveSession();
            renderGrid();
            updateGenerateBtn();
          } else if (data.editIndex !== undefined && data.editIndex !== null) {
            // This is an edit but index is out of bounds - treat as replacement of last screenshot
            console.warn('Edit index out of bounds, replacing last screenshot');
            if (state.screenshots.length > 0) {
              state.screenshots[state.screenshots.length - 1] = data.result;
              showToast("Screenshot updated!", "success");
              saveSession();
              renderGrid();
              updateGenerateBtn();
              if (data.fromResultPanel) {
                displayResultPanel();
              }
            }
          }
        }
        
        // Clear annotation data
        chrome.storage.local.remove(ANNOTATION_DATA_KEY);
      }
      resolve();
    });
  });
}

// ── Init ─────────────────────────────────────────────────────────────────────
async function loadPageMeta() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) {
      state.pageUrl   = tab.url || "";
      state.pageTitle = tab.title || "";
      const domain = new URL(tab.url).hostname.replace("www.", "");
      if (pageMeta) pageMeta.textContent = domain.length > 30 ? domain.slice(0, 28) + "…" : domain;
    }
  } catch (e) {
    if (pageMeta) pageMeta.textContent = "Unknown page";
  }
}

// Startup is split so the popup paints its real state fast: only what the first
// render needs (session, settings, page meta, annotation hand-off) is awaited —
// all local and run in parallel. The service-worker round trip (slow when Chrome
// has suspended the worker) and the video/GIF decode run after the first render.
async function init() {
  // Settings run after the restore: they reset fields that are hidden in settings
  await Promise.all([restoreSession().then(loadFieldSettings), loadPageMeta()]);

  // Needs the restored screenshots (it replaces/appends one)
  await checkAnnotationResult();

  chrome.runtime.sendMessage({ type: "CHECK_API_KEY" }, (res) => {
    if (res?.ok) {
      state.isAuthenticated = true;
      authBadge.textContent = "⬤ connected";
      authBadge.classList.add("connected");
    } else if (res) {
      state.keyMissing = true;
      $("key-banner").hidden = false;
    }
  });
  $("btn-add-key").addEventListener("click", openSettings);

  $("btn-settings").addEventListener("click", openSettings);

  $("btn-insights").addEventListener("click", () => {
    chrome.tabs.create({ url: chrome.runtime.getURL("history.html") });
  });

  // Batch opens in its own tab: it needs room for a review list, and the popup
  // closes as soon as focus leaves it. The batch page reads the target page and
  // this session's screenshots from storage.
  $("btn-batch").addEventListener("click", () => openBatch());

  // A keystroke during the typing animation: finish revealing the transcript first
  // so the edit applies to the full text (and the animation can't overwrite it).
  // Keep the caret where the user put it, unless it was at the end of the
  // partially typed text — then they're appending, so move it to the new end.
  noteInput.addEventListener("beforeinput", () => {
    if (!isNoteTyping()) return;
    const { selectionStart, selectionEnd, value } = noteInput;
    const caretAtEnd = selectionStart === value.length && selectionEnd === value.length;
    flushNoteTyping();
    if (!caretAtEnd) noteInput.setSelectionRange(selectionStart, selectionEnd);
  });

  noteInput.addEventListener("input",  () => {
    updateSteps(); updateGenerateBtn(); saveSession(); syncNoteInput();
    // Sync manual edits back to content script so speech appends to edited text
    if (state.isListening && state.micTarget === "note" && !state.isTranscriptUpdate) {
      syncTranscriptToContentScript();
    }
  });
  fieldComp.addEventListener("input",  saveSession);
  fieldSev.addEventListener("change",  saveSession);

  // Clear note button
  btnClearNote.addEventListener("click", () => {
    if (activeNoteRefine) cancelNoteRefine(); // a late reply must not refill a cleared note
    cancelNoteTyping();
    noteInput.value = "";
    syncNoteInput();
    // While dictating, reset the recognizer's text too — otherwise the next
    // transcript update would bring the cleared text straight back.
    if (state.isListening) syncTranscriptToContentScript();
    updateSteps();
    updateGenerateBtn();
    saveSession();
    noteInput.focus();
  });

  // Initial size + clear button for restored note text
  syncNoteInput();

  setupSpeechRecognition();
  renderGrid();
  updateGenerateBtn();

  // Restore result panel if we had a generated ticket
  if (state.hasRestoredResult) {
    showRestoredResult();
  }

  // ── After first render ──
  // A ticket that finished while the popup was closed, or one still generating
  const generationCheck = checkGenerationStatus().then(() => {
    if (state.hasRestoredResult && !resultPanel.classList.contains("visible")) {
      showRestoredResult();
    }
  });

  // A milestone reached while the popup was closed (e.g. from a batch)
  showPendingMilestone($("milestone-slot"));

  // Recorded media: decoded off the critical path, then shown wherever it belongs
  const mediaChecks = [checkGifRecording()];
  if (state.videoRecordingEnabled) mediaChecks.push(checkVideoRecording());
  Promise.all(mediaChecks).then(syncResultMedia);

  // First run: once everything above shows there's no report in progress
  Promise.all([generationCheck, ...mediaChecks]).then(maybeStartTour);
}

// ── Check Mic State (for restoring UI on popup reopen) ───────────────────────
async function checkMicState() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || tab.url?.startsWith("chrome://")) return;

    chrome.tabs.sendMessage(tab.id, { type: "CHECK_MIC_STATE" }, (response) => {
      if (chrome.runtime.lastError) return;
      if (response?.listening) {
        state.isListening = true;
        state.micTarget = response.target === "chat" ? "chat" : "note";
        setMicButtons(state.micTarget);
        if (state.micTarget === "note") startMicTimer();
      }
    });
  } catch (e) { /* ignore */ }
}

// ── Speech Recognition (via content script) ──────────────────────────────────
function setupSpeechRecognition() {
  // Check if mic is already recording when popup opens
  checkMicState();

  // Listen for messages from content script
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "MIC_STATE") {
      // Note: content.js auto-restarts recognition across silence gaps — each restart
      // re-sends listening:true (startMicTimer ignores it while running), but
      // listening:false is only sent on a real stop, so the timer stays continuous.
      state.isListening = msg.listening;
      if (msg.listening) {
        state.micTarget = msg.target === "chat" ? "chat" : "note";
        setMicButtons(state.micTarget);
        if (state.micTarget === "note") startMicTimer(); // no-op if already running; covers starts via keyboard shortcut
      } else {
        setMicButtons(null);
        stopMicTimer(); // covers stops via keyboard shortcut
      }
    }

    if (msg.type === "MIC_TRANSCRIPT" && msg.target === "chat") {
      // Dictated feedback: fill the chat box; sending stays a deliberate step.
      state.isTranscriptUpdate = true;
      chatInput.value = msg.text;
      chatInput.scrollTop = chatInput.scrollHeight;
      state.isTranscriptUpdate = false;
      return;
    }

    if (msg.type === "MIC_TRANSCRIPT") {
      if (msg.isFinal) {
        // Recording stopped — finish the last words quickly, but persist the
        // complete text right away in case the popup closes mid-animation.
        typeNoteTo(msg.text, { final: true });
        saveSession(false, msg.text);
      } else {
        typeNoteTo(msg.text);
      }
    }

    if (msg.type === "MIC_ERROR") {
      state.isListening = false;
      setMicButtons(null);
      stopMicTimer();
      if (msg.error === "not-allowed") {
        showError("Mic denied. Allow microphone access on this page and try again.");
      } else if (msg.error !== "aborted") {
        showError("Speech error: " + msg.error);
      }
    }
  });

  // Mic buttons: the description's and the chat's share one recognizer
  btnMic.addEventListener("click", () => toggleMic("note"));
  btnChatMic.addEventListener("click", () => toggleMic("chat"));

  // Keyboard shortcut while the popup is open: chat box when a ticket is on screen
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "SHORTCUT_TOGGLE_MIC") {
      toggleMic(resultPanel.classList.contains("visible") ? "chat" : "note");
    }
  });
}

// Shows which field is recording ("note", "chat" or null for none).
function setMicButtons(target) {
  const on = (btn, recording, idleTitle) => {
    btn.classList.toggle("recording", recording);
    btn.textContent = recording ? "⏹️" : "🎙️";
    btn.title = recording ? "Stop recording" : idleTitle;
    btn.setAttribute("aria-label", btn.title);
    btn.setAttribute("aria-pressed", String(recording));
  };
  on(btnMic, target === "note", "Record voice note");
  on(btnChatMic, target === "chat", "Dictate feedback");
}

async function getActiveWebTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error("Cannot access this page for voice recording.");
  if (tab.url.startsWith("chrome://") || tab.url.startsWith("chrome-extension://")) {
    throw new Error("Voice recording doesn't work on Chrome internal pages. Navigate to a website first.");
  }
  return tab;
}

function sendToTab(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) reject(new Error("Could not connect to page. Try refreshing the page."));
      else resolve(response);
    });
  });
}

// Waits (briefly) until the page's recognizer has really stopped, so a new
// recording for the other field can start.
async function waitForMicStopped(tabId, ms = 2000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const res = await sendToTab(tabId, { type: "CHECK_MIC_STATE" }).catch(() => null);
    if (!res?.listening) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

// Starts or stops dictation into "note" or "chat". Starting one field while
// the other is recording stops the other first.
async function toggleMic(target) {
  clearError();
  try {
    const tab = await getActiveWebTab();
    if (state.isListening) {
      const switching = state.micTarget !== target;
      await sendToTab(tab.id, { type: "STOP_MIC" });
      stopMicTimer();
      if (!switching) return;
      if (!(await waitForMicStopped(tab.id))) return;
    }
    const field = target === "chat" ? chatInput : noteInput;
    const { bugReporterSettings: settings } = await chrome.storage.local.get("bugReporterSettings");
    const res = await sendToTab(tab.id, {
      type: "START_MIC",
      lang: settings?.voiceLanguage, // the page script never reads settings itself
      target,
      existingText: field.value ? field.value + " " : ""
    });
    if (!res?.success) throw new Error(res?.error || "Failed to start recording.");
    state.micTarget = target;
    if (target === "note") startMicTimer();
  } catch (err) {
    const msg = err.message.startsWith("Could not") || err.message.startsWith("Voice") || err.message.startsWith("Cannot")
      ? err.message
      : "Failed to toggle mic: " + err.message;
    if (target === "chat") showToast(msg, "error", 4000); else showError(msg);
  }
}

// Stops chat dictation (e.g. right before sending), so late words can't
// refill the box after it was cleared.
async function stopChatDictation() {
  if (!state.isListening || state.micTarget !== "chat") return;
  try {
    const tab = await getActiveWebTab();
    await sendToTab(tab.id, { type: "STOP_MIC" });
  } catch (e) { /* page gone — nothing to stop */ }
  state.isListening = false;
  setMicButtons(null);
}

// ── Mic recording timer ──────────────────────────────────────────────────────
let micTimerInterval = null;
let micTimerStart = null;

function startMicTimer() {
  if (micTimerInterval) return;
  micTimerStart = Date.now();
  micTimer.style.display = "block";
  micTimer.textContent = "0:00";
  updateRefineVisibility();
  micTimerInterval = setInterval(() => {
    const elapsed = Math.floor((Date.now() - micTimerStart) / 1000);
    const mins = Math.floor(elapsed / 60);
    const secs = elapsed % 60;
    micTimer.textContent = `${mins}:${secs.toString().padStart(2, "0")}`;
  }, 1000);
}

function stopMicTimer() {
  if (micTimerInterval) {
    clearInterval(micTimerInterval);
    micTimerInterval = null;
  }
  micTimer.style.display = "none";
  updateRefineVisibility();
}

// ── Screenshot grid ───────────────────────────────────────────────────────────
// Everything captured for this report: screenshots plus the GIF and video.
function mediaCount() {
  return state.screenshots.length + (state.gifBlobUrl ? 1 : 0) + (state.videoBlobUrl ? 1 : 0);
}

// A GIF or video as a tile in the same grid as the screenshots: click to view,
// ✕ top right, and Download in place of Edit, since recordings aren't sent to the
// AI and have to be attached by hand. No copy button: Chrome's clipboard can't
// hold GIF or video files.
function buildRecordingTile(kind) {
  const isGif = kind === "gif";
  const name = isGif ? "GIF" : "video";
  const tile = document.createElement("div");
  tile.className = "screenshot-thumb";
  tile.dataset.kind = kind;
  tile.title = `Click to view the ${name}. Download it to attach it to your ticket.`;
  tile.addEventListener("click", isGif ? viewGif : viewVideo);
  makeTileFocusable(tile, isGif ? "GIF recording" : "Video recording");

  const media = document.createElement(isGif ? "img" : "video");
  if (isGif) {
    media.alt = "GIF recording";
  } else {
    media.muted = true;
    media.playsInline = true;
    media.preload = "auto"; // so the first frame shows as the thumbnail
  }
  media.src = isGif ? state.gifBlobUrl : state.videoBlobUrl;
  tile.appendChild(media);

  if (!isGif) {
    const play = document.createElement("span");
    play.className = "thumb-play";
    play.setAttribute("aria-hidden", "true");
    play.innerHTML = icons.play;
    tile.appendChild(play);
  }

  const badge = document.createElement("span");
  badge.className = "thumb-num rec-badge";
  badge.textContent = isGif ? "GIF" : "VIDEO";

  const button = (className, label, onClick) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = className;
    b.title = label;
    b.setAttribute("aria-label", label);
    b.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
    return b;
  };
  const download = button("thumb-download", `Download ${name}`, isGif ? downloadGif : downloadVideo);
  download.innerHTML = icons.download;
  const del = button("thumb-del", `Remove ${name}`, isGif ? confirmDeleteGif : confirmDeleteVideo);
  del.textContent = "✕";

  tile.append(badge, download, del);
  return tile;
}

// Opens a tile's preview from the keyboard (its buttons keep their own keys).
function makeTileFocusable(tile, label) {
  tile.tabIndex = 0;
  tile.setAttribute("role", "group");
  tile.setAttribute("aria-label", `${label}. Press Enter to view.`);
  tile.addEventListener("keydown", (e) => {
    if (e.target === tile && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); tile.click(); }
  });
}

function renderGrid() {
  screenshotGrid.innerHTML = "";

  state.screenshots.forEach((src, i) => {
    const thumb = document.createElement("div");
    thumb.className = "screenshot-thumb media-item";
    thumb.title = "Click to preview";

    // Safe DOM creation (no innerHTML with user data)
    const img = document.createElement("img");
    img.decoding = "async"; // full-size PNGs — don't block the popup while decoding
    img.src = src;
    img.alt = `Screenshot ${i + 1}`;

    const numSpan = document.createElement("span");
    numSpan.className = "thumb-num";
    numSpan.textContent = `#${i + 1}`;

    // Edit button
    const editBtn = document.createElement("button");
    editBtn.className = "thumb-edit";
    editBtn.dataset.index = i;
    editBtn.title = "Edit";
    editBtn.setAttribute("aria-label", `Edit screenshot ${i + 1}`);
    editBtn.textContent = "✏️";
    editBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openScreenshotForEdit(i);
    });

    const delBtn = document.createElement("button");
    delBtn.className = "thumb-del";
    delBtn.dataset.index = i;
    delBtn.title = "Remove";
    delBtn.setAttribute("aria-label", `Remove screenshot ${i + 1}`);
    delBtn.textContent = "✕";
    delBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const confirmed = await showConfirmDialog(
        "Delete Screenshot?",
        `Remove screenshot #${i + 1}? This cannot be undone.`,
        "Delete"
      );
      if (confirmed) removeScreenshot(i);
    });

    // Click thumbnail to preview
    thumb.addEventListener("click", () => showPreview(i));
    makeTileFocusable(thumb, `Screenshot ${i + 1}`);

    thumb.appendChild(img);
    thumb.appendChild(numSpan);
    thumb.appendChild(editBtn);
    thumb.appendChild(delBtn);
    thumb.appendChild(makeMediaCopyButton(`Copy screenshot ${i + 1}`, () => copyScreenshot(src, i + 1)));
    screenshotGrid.appendChild(thumb);
  });

  if (state.gifBlobUrl) screenshotGrid.appendChild(buildRecordingTile("gif"));
  if (state.videoBlobUrl) screenshotGrid.appendChild(buildRecordingTile("video"));

  // Nothing captured → hide the whole section, heading included
  const total = mediaCount();
  $("screenshots-section").style.display = total > 0 ? "block" : "none";
  shotCount.style.display = total > 0 ? "inline-flex" : "none";
  shotCount.textContent = total;
  btnClearAll.style.display = total > 1 ? "inline-block" : "none";
  updateCopyAllButtons();
  updateSteps();
}

// Open screenshot in annotation editor for editing
async function openScreenshotForEdit(index) {
  const screenshot = state.screenshots[index];
  if (!screenshot) return;

  // Get current tab ID to return to later
  const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });

  // Store screenshot for annotation editor along with return info
  chrome.storage.local.set({
    [ANNOTATION_DATA_KEY]: {
      screenshot: screenshot,
      completed: false,
      returnTabId: currentTab?.id || null,
      editIndex: index  // Track which screenshot we're editing
    }
  }, () => {
    // Open annotation editor in new tab
    chrome.tabs.create({
      url: chrome.runtime.getURL("annotate.html")
    });
  });
}

// Edit screenshot from result panel
async function editScreenshotFromResult(index) {
  if (index < 0 || index >= state.screenshots.length) return;

  const screenshot = state.screenshots[index];
  
  // Get current tab ID to return to later
  const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });

  // Store screenshot for annotation editor along with return info
  chrome.storage.local.set({
    [ANNOTATION_DATA_KEY]: {
      screenshot: screenshot,
      completed: false,
      returnTabId: currentTab?.id || null,
      editIndex: index,  // Track which screenshot we're editing
      fromResultPanel: true  // Flag to return to result panel
    }
  }, () => {
    // Open annotation editor in new tab
    chrome.tabs.create({
      url: chrome.runtime.getURL("annotate.html")
    });
  });
}

function removeScreenshot(index) {
  state.screenshots.splice(index, 1);
  saveSession();
  renderGrid();
  updateGenerateBtn();
}

// ── Steps ─────────────────────────────────────────────────────────────────────
function updateSteps() {
  // Media and text are each enough on their own, so a text-only report goes
  // straight to Generate instead of waiting on "Capture".
  const hasMedia = mediaCount() > 0;
  const hasNote = !!noteInput.value.trim();
  const current = hasNote ? 3 : hasMedia ? 2 : 1;
  const done = { 1: hasMedia, 2: hasNote, 3: false };
  for (const n of [1, 2, 3]) {
    const el = $(`step-${n}`);
    el.className = "step" + (done[n] ? " done" : n === current ? " active" : "");
    if (n === current) el.setAttribute("aria-current", "step"); else el.removeAttribute("aria-current");
  }
}

// ── Capture ───────────────────────────────────────────────────────────────────
const ANNOTATION_DATA_KEY = "bugReporterAnnotationData";

async function getCaptureDelay() {
  return new Promise(resolve => {
    chrome.storage.local.get("bugReporterSettings", (result) => {
      const settings = result.bugReporterSettings || {};
      resolve(settings.captureDelay || 0);
    });
  });
}

async function waitWithCountdown(seconds) {
  if (seconds <= 0) return;
  for (let i = seconds; i > 0; i--) {
    showToast(`Capturing in ${i}…`, "info");
    await new Promise(r => setTimeout(r, 1000));
  }
}

btnCapture.addEventListener("click", async () => {
  if (state.screenshots.length >= MAX_SCREENSHOTS) {
    showError(`Max ${MAX_SCREENSHOTS} screenshots. Remove one first.`); return;
  }
  btnCapture.disabled = true;
  const delay = await getCaptureDelay();
  if (delay > 0) {
    btnCapture.textContent = `Waiting ${delay}s…`;
    await waitWithCountdown(delay);
  }
  btnCapture.textContent = "Capturing…";
  try {
    const res = await chrome.runtime.sendMessage({ type: "CAPTURE_SCREENSHOT" });
    if (res?.ok) {
      state.screenshots.push(res.dataUrl);
      saveSession(); renderGrid(); updateGenerateBtn(); clearError();
    } else {
      showError("Screenshot failed: " + (res?.error || "unknown"));
    }
  } catch (e) {
    showError("Screenshot failed: " + e.message);
  } finally {
    btnCapture.disabled = false;
    btnCapture.innerHTML = `<span>📸</span> Capture current screen <span class="shortcut">click</span>`;
  }
});

// Screenshot taken via keyboard shortcut while the popup is open — background hands
// it over instead of writing storage, so this popup's in-memory session stays authoritative.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type !== "SHORTCUT_SCREENSHOT" || !msg.dataUrl) return;
  if (state.screenshots.length >= MAX_SCREENSHOTS) {
    showError(`Max ${MAX_SCREENSHOTS} screenshots. Remove one first.`); return;
  }
  state.screenshots.push(msg.dataUrl);
  saveSession(); renderGrid(); updateGenerateBtn(); clearError();
  showToast("Screenshot captured (shortcut)", "success");
});

// ── Capture & Annotate ────────────────────────────────────────────────────────
btnAnnotate.addEventListener("click", async () => {
  if (state.screenshots.length >= MAX_SCREENSHOTS) {
    showError(`Max ${MAX_SCREENSHOTS} screenshots. Remove one first.`); return;
  }
  btnAnnotate.disabled = true;
  const delay = await getCaptureDelay();
  if (delay > 0) {
    btnAnnotate.textContent = `Waiting ${delay}s…`;
    await waitWithCountdown(delay);
  }
  btnAnnotate.textContent = "Capturing…";
  try {
    const res = await chrome.runtime.sendMessage({ type: "CAPTURE_SCREENSHOT" });
    if (res?.ok) {
      // Get current tab ID to return to later
      const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });

      // Store screenshot for annotation editor along with return tab info
      chrome.storage.local.set({
        [ANNOTATION_DATA_KEY]: {
          screenshot: res.dataUrl,
          completed: false,
          returnTabId: currentTab?.id || null
        }
      }, () => {
        // Open annotation editor in new tab
        chrome.tabs.create({
          url: chrome.runtime.getURL("annotate.html")
        });
      });
    } else {
      showError("Screenshot failed: " + (res?.error || "unknown"));
    }
  } catch (e) {
    showError("Screenshot failed: " + e.message);
  } finally {
    btnAnnotate.disabled = false;
    btnAnnotate.innerHTML = `<span>✏️</span> Capture & Annotate <span class="shortcut">crop/mark</span>`;
  }
});

// ── Upload Photo ─────────────────────────────────────────────────────────────
function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

btnUpload.addEventListener("click", () => {
  if (state.screenshots.length >= MAX_SCREENSHOTS) {
    showError(`Max ${MAX_SCREENSHOTS} screenshots. Remove one first.`); return;
  }
  uploadInput.click();
});

uploadInput.addEventListener("change", async () => {
  const files = Array.from(uploadInput.files || []);
  uploadInput.value = ""; // allow re-selecting the same file later

  const room = MAX_SCREENSHOTS - state.screenshots.length;
  if (room <= 0) {
    showError(`Max ${MAX_SCREENSHOTS} screenshots. Remove one first.`); return;
  }
  if (files.length > room) {
    showError(`Only ${room} more screenshot(s) allowed — added the first ${room}.`);
  }

  for (const file of files.slice(0, room)) {
    if (!file.type.startsWith("image/")) continue;
    try {
      const dataUrl = await toPngDataUrl(await readFileAsDataUrl(file));
      state.screenshots.push(dataUrl);
    } catch (e) {
      showError("Upload failed: " + e.message);
    }
  }
  saveSession(); renderGrid(); updateGenerateBtn(); clearError();
});

// Record buttons keep their icon and ⓘ hint; status changes only swap the label
// text (rewriting innerHTML would delete the ⓘ and its click-swallow listener).
function setButtonText(btn, text) {
  const label = btn.querySelector(".btn-text");
  if (label) label.textContent = text;
  else btn.textContent = text;
}

// ── Video Recording ───────────────────────────────────────────────────────────
const VIDEO_RECORDING_KEY = "bugReporterVideoRecording";

btnRecord.addEventListener("click", async () => {
  // Get current tab to inject controls into
  const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!currentTab || currentTab.url.startsWith("chrome://") || currentTab.url.startsWith("chrome-extension://")) {
    showError("Cannot record on this page. Navigate to a regular website first.");
    return;
  }

  btnRecord.disabled = true;
  setButtonText(btnRecord, "Opening recorder...");

  // Get capture delay to pass to recorder
  const delay = await getCaptureDelay();

  // Store target tab ID and delay for recorder to use
  chrome.storage.local.set({
    [VIDEO_RECORDING_KEY]: {
      targetTabId: currentTab.id,
      isRecording: false,
      captureDelay: delay // Pass delay to recorder
    }
  }, () => {
    // Open dedicated recording page in new tab
    chrome.tabs.create({
      url: chrome.runtime.getURL("recorder.html")
    });
    
    // Reset button state
    btnRecord.disabled = false;
    setButtonText(btnRecord, "Record Video");
  });
});

// Check for completed video recording when popup opens
// Native base64 decode via a data: URL — far faster than an atob + charCodeAt
// loop for multi-MB recordings, and it doesn't block the popup's main thread.
async function base64ToBlob(b64, type) {
  const res = await fetch(`data:${type};base64,${b64}`);
  return res.blob();
}

// Updates flags on a stored recording *only if that same recording is still there*.
// Writing back a copy read earlier would re-create a recording that was deleted in
// the meantime (that is how a deleted video could reappear).
async function patchRecording(key, expected, patch) {
  const current = (await chrome.storage.local.get(key))[key];
  const same = current &&
    (current.videoBlobBase64 || current.gifBlobBase64) &&
    current.savedAt === expected.savedAt &&
    (current.videoBlobBase64 || current.gifBlobBase64).length === (expected.videoBlobBase64 || expected.gifBlobBase64).length;
  if (!same) return false;
  Object.assign(expected, patch);
  await chrome.storage.local.set({ [key]: { ...current, ...patch } });
  return true;
}

async function checkVideoRecording() {
  return new Promise((resolve) => {
    chrome.storage.local.get(VIDEO_RECORDING_KEY, async (result) => {
      const data = result[VIDEO_RECORDING_KEY];
      if (data && data.videoBlobBase64) {
        // Restore video blob URL from base64
        const blob = await base64ToBlob(data.videoBlobBase64, data.videoMimeType || 'video/webm');
        if (state.videoBlobUrl?.startsWith("blob:")) URL.revokeObjectURL(state.videoBlobUrl);
        state.videoBlobUrl = URL.createObjectURL(blob);
        state.videoExtension = data.videoExtension || 'webm';

        // Show it in the media grid (video is NOT sent to AI - only for download)
        btnRecord.style.display = "none";
        renderGrid();

        // Add transcript to notes if available and not already added
        if (data.transcript && data.transcript.trim() && !data.transcriptAdded) {
          const existingNotes = noteInput.value.trim();
          const transcriptText = `[Voice transcript] ${data.transcript.trim()}`;

          if (existingNotes) {
            noteInput.value = existingNotes + "\n\n" + transcriptText;
          } else {
            noteInput.value = transcriptText;
          }
          syncNoteInput(); // can land after the first render
          updateSteps();
          saveSession();
          updateGenerateBtn();
          showToast("Voice transcript added to notes!", "info");
          
          // Mark transcript as added to prevent re-adding
          await patchRecording(VIDEO_RECORDING_KEY, data, { transcriptAdded: true });
        }

        // Announce once per recording, not on every popup open.
        if (!data.announced) {
          showToast("Video ready for download!", "success");
          await patchRecording(VIDEO_RECORDING_KEY, data, { announced: true });
        }

        // Keep the recording data in storage for persistence across popup sessions
        // Only remove when user explicitly deletes or resets
      }
      resolve();
    });
  });
}

// View video in the preview modal — no download needed to check the recording
function viewVideo() {
  if (!state.videoBlobUrl) {
    showToast("No video available to view", "error");
    return;
  }
  showMediaPreview(state.videoBlobUrl, "Video recording", "video");
}

// Download video from result panel
btnResultDownloadVideo.addEventListener("click", () => {
  downloadVideo();
});

// Delete video from result panel
btnResultDeleteVideo.addEventListener("click", async () => {
  const confirmed = await showConfirmDialog(
    "Remove Video?",
    "This will remove the video from this bug report. You can still record a new one.",
    "Remove"
  );
  if (confirmed) {
    deleteVideo();
  }
});

function downloadVideo() {
  if (!state.videoBlobUrl) {
    showToast("No video available to download", "error");
    return;
  }

  // Create download link
  const a = document.createElement("a");
  a.href = state.videoBlobUrl;
  a.download = `bug-recording-${Date.now()}.${state.videoExtension}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  showToast("Video downloaded!", "success");
}

// Shared function to delete video
function deleteVideo() {
  // Revoke blob URL to free memory
  if (state.videoBlobUrl) {
    URL.revokeObjectURL(state.videoBlobUrl);
    state.videoBlobUrl = null;
  }

  // Clear video from storage, and re-save the session so nothing stale about the
  // video survives the popup closing.
  chrome.storage.local.remove(VIDEO_RECORDING_KEY);
  saveSession();

  // Reset capture panel UI
  btnRecord.style.display = "block";
  renderGrid();

  // Update result panel if it's visible
  if (resultVideo) {
    resultVideo.style.display = "none";
    resultVideoPlayer.src = "";
  }
}

// ── GIF Recording ─────────────────────────────────────────────────────────────
const GIF_RECORDING_KEY = "bugReporterGifRecording";

btnGif.addEventListener("click", async () => {
  const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!currentTab || currentTab.url.startsWith("chrome://") || currentTab.url.startsWith("chrome-extension://")) {
    showError("Cannot record on this page. Navigate to a regular website first.");
    return;
  }

  btnGif.disabled = true;
  setButtonText(btnGif, "Starting GIF recording...");

  chrome.runtime.sendMessage({ type: "START_GIF_RECORDING", tabId: currentTab.id }, (res) => {
    btnGif.disabled = false;
    setButtonText(btnGif, "Record GIF");

    if (!res || !res.ok) {
      showError("Failed to start GIF recording: " + (res && res.error ? res.error : "Unknown error"));
      return;
    }

    // Close the popup so the user can interact with the page being recorded —
    // a floating control chip on the page itself stops the recording.
    window.close();
  });
});

// Generous ceiling past the recorder's own 12s capture + 45s render timeout — if a
// recording/rendering flag is still set well past that, the offscreen document died
// without ever reporting back, so treat it as stuck rather than blocking the button
// forever with no way to recover.
const GIF_STUCK_TIMEOUT_MS = 90000;

// Check for an in-progress or completed GIF recording when popup opens
async function checkGifRecording() {
  return new Promise((resolve) => {
    chrome.storage.local.get(GIF_RECORDING_KEY, async (result) => {
      const data = result[GIF_RECORDING_KEY];

      if (data && data.gifBlobBase64) {
        const blob = await base64ToBlob(data.gifBlobBase64, 'image/gif');
        if (state.gifBlobUrl) URL.revokeObjectURL(state.gifBlobUrl);
        state.gifBlobUrl = URL.createObjectURL(blob);

        // Show it in the media grid (GIF is NOT sent to AI - only for download)
        btnGif.style.display = "none";
        renderGrid();

        // Announce once per recording, not on every popup open.
        if (!data.announced) {
          showToast("GIF ready for download!", "success");
          await patchRecording(GIF_RECORDING_KEY, data, { announced: true });
        }
        resolve();
        return;
      }

      if (data && (data.isRecording || data.rendering)) {
        const isStuck = data.startTime && (Date.now() - data.startTime > GIF_STUCK_TIMEOUT_MS);
        if (isStuck) {
          chrome.storage.local.remove(GIF_RECORDING_KEY);
          btnGif.disabled = false;
          setButtonText(btnGif, "Record GIF");
          showToast("Previous GIF recording got stuck and was reset — try again.", "warning");
          resolve();
          return;
        }

        btnGif.disabled = true;
        setButtonText(btnGif, data.rendering
          ? "Rendering GIF… please wait"
          : "Recording GIF… (use on-page control to stop)");
        resolve();
        return;
      }

      if (data && data.error) {
        chrome.storage.local.remove(GIF_RECORDING_KEY);
        btnGif.disabled = false;
        setButtonText(btnGif, "Record GIF");
        showError("GIF recording failed: " + data.error);
      }

      resolve();
    });
  });
}

// Live-update the popup if it's still open through the offscreen recorder's lifecycle
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "GIF_RECORDING_FINISHED") {
    checkGifRecording();
  } else if (msg.type === "GIF_RECORDING_RENDERING") {
    btnGif.disabled = true;
    setButtonText(btnGif, "Rendering GIF… please wait");
  } else if (msg.type === "GIF_RECORDING_ERROR") {
    btnGif.disabled = false;
    setButtonText(btnGif, "Record GIF");
    showError("GIF recording failed: " + (msg.error || "Unknown error"));
  }
});

// View GIF in the preview modal — no download needed to check what was captured
function viewGif() {
  if (!state.gifBlobUrl) {
    showToast("No GIF available to view", "error");
    return;
  }
  showMediaPreview(state.gifBlobUrl, "GIF recording");
}

resultGifPlayer.addEventListener("click", viewGif);

// Download GIF from result panel
btnResultDownloadGif.addEventListener("click", () => {
  downloadGif();
});

// Delete GIF from result panel
btnResultDeleteGif.addEventListener("click", async () => {
  const confirmed = await showConfirmDialog(
    "Remove GIF?",
    "This will remove the GIF from this bug report. You can still record a new one.",
    "Remove"
  );
  if (confirmed) {
    deleteGif();
  }
});

function downloadGif() {
  if (!state.gifBlobUrl) {
    showToast("No GIF available to download", "error");
    return;
  }

  const a = document.createElement("a");
  a.href = state.gifBlobUrl;
  a.download = `bug-recording-${Date.now()}.gif`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  showToast("GIF downloaded!", "success");
}

// Shared function to delete GIF
function deleteGif({ silent = false } = {}) {
  if (state.gifBlobUrl) {
    URL.revokeObjectURL(state.gifBlobUrl);
    state.gifBlobUrl = null;
  }

  chrome.storage.local.remove(GIF_RECORDING_KEY);

  btnGif.style.display = "block";
  renderGrid();

  if (resultGif) {
    resultGif.style.display = "none";
    resultGifPlayer.src = "";
  }
  
  // Update session storage
  saveSession();

  if (!silent) showToast("GIF removed", "info");
}

// Delete video
async function confirmDeleteVideo() {
  const confirmed = await showConfirmDialog(
    "Delete Video?",
    "Remove the recorded video?",
    "Delete"
  );
  if (!confirmed) return;

  deleteVideo();
}

// Delete GIF
async function confirmDeleteGif() {
  const confirmed = await showConfirmDialog(
    "Delete GIF?",
    "Remove the recorded GIF?",
    "Delete"
  );
  if (!confirmed) return;

  deleteGif();
}

// ── Clear all media ─────────────────────────────────────────────────────────
btnClearAll.addEventListener("click", async () => {
  const count = mediaCount();
  if (count === 0) return;

  const shots = state.screenshots.length;
  const parts = [
    shots ? `${shots} screenshot${shots === 1 ? "" : "s"}` : "",
    state.gifBlobUrl ? "the GIF" : "",
    state.videoBlobUrl ? "the video" : ""
  ].filter(Boolean);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  const confirmed = await showConfirmDialog("Clear All Media?", `Remove ${list}? This cannot be undone.`, "Clear All");
  if (!confirmed) return;

  state.screenshots = [];
  if (state.gifBlobUrl) deleteGif({ silent: true });
  if (state.videoBlobUrl) deleteVideo();
  saveSession();
  renderGrid();
  updateGenerateBtn();
  showToast(`${count} items cleared`, "info");
});

// ── Generate ──────────────────────────────────────────────────────────────────
function updateGenerateBtn() {
  if (state.isLoading) return; // setLoading owns the button until it's done
  const hasScreenshots = state.screenshots.length > 0;
  const hasNotes = noteInput.value.trim().length > 0;
  const canGenerate = hasScreenshots || hasNotes; // Allow either screenshots OR notes

  btnGenerate.disabled = !canGenerate;
  if (canGenerate) {
    btnGenerate.innerHTML = `<span>✨</span> Generate Ticket`;
  } else {
    btnGenerate.innerHTML = `<span>📝</span> Add media or description first`;
  }
}

// Opens the batch page for the current tab. `rawText` (optional) pre-fills its
// issue list — used when the popup's description turns out to be a list.
async function openBatch(rawText = "") {
  saveSession();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await chrome.storage.local.set({
    bugReporterBatchLaunch: {
      targetTabId: tab?.id || null,
      pageUrl: tab?.url || "",
      pageTitle: tab?.title || "",
      rawText,
      at: Date.now()
    }
  });
  chrome.tabs.create({ url: chrome.runtime.getURL("batch.html") });
}

btnGenerate.addEventListener("click", async (event) => {
  const hasScreenshots = state.screenshots.length > 0;
  const hasNotes = noteInput.value.trim().length > 0;

  if (!hasScreenshots && !hasNotes) return;
  if (state.keyMissing) {
    showError("Add an AI key first. BugReporter uses it to write your tickets.", { settings: true });
    return;
  }

  // A bulleted list of several problems would be merged into one ticket here.
  // Offer the batch flow — but only on a real click, not on Regenerate, where
  // the reporter has already chosen.
  if (event.isTrusted && TicketUtils.looksLikeIssueList(noteInput.value)) {
    const n = TicketUtils.countBulletItems(noteInput.value);
    const asBatch = await showConfirmDialog(
      "Several issues?",
      `Your description lists ${n} items. Create a separate ticket for each in a batch, or one ticket that covers all of them?`,
      "Open as batch",
      "One ticket"
    );
    if (asBatch === null) return; // dismissed with Esc
    if (asBatch) {
      await openBatch(noteInput.value.trim());
      return;
    }
  }
  setLoading(true); clearError();
  loadingText.textContent = hasScreenshots
    ? "Analyzing screenshots and generating the ticket…"
    : "Generating the ticket…";

  const fullNote = [
    noteInput.value.trim(),
    state.enabledFields.includes("component") && fieldComp.value.trim() ? `Component/Area: ${fieldComp.value.trim()}` : "",
    state.enabledFields.includes("severity") ? `Severity: ${fieldSev.value}` : ""
  ].filter(Boolean).join("\n");

  // Environment of the page being reported (not this popup window)
  const env = await getPageEnvironment();

  try {
    const res = await chrome.runtime.sendMessage({
      type: "GENERATE_TICKET",
      payload: {
        screenshots: state.screenshots,
        audioNote: fullNote,
        pageUrl: state.pageUrl,
        pageTitle: state.pageTitle,
        screenInfo: env.screenInfo,
        browserInfo: env.browser,
        osInfo: env.os,
        // Details for the local history (Insights). Thumbnail only, never full media.
        history: {
          note: noteInput.value.trim(),
          severity: state.enabledFields.includes("severity") ? fieldSev.value : "",
          component: state.enabledFields.includes("component") ? fieldComp.value.trim() : "",
          screenshotCount: state.screenshots.length,
          hasVideo: !!state.videoBlobUrl,
          hasGif: !!state.gifBlobUrl,
          thumbnail: await makeThumbnail(state.screenshots[0])
        }
      }
    });
    if (res?.ok && res.generationId) {
      // Generation started in background - store ID and start polling
      state.currentGenerationId = res.generationId;
      startGenerationPolling();
    } else if (res?.ok && res.ticket) {
      // Direct response (legacy support)
      showResult(res.ticket);
      setLoading(false);
      showToast("Ticket generated successfully!", "success");
    } else {
      setLoading(false);
      showError("Couldn't start generation: " + (res?.error || "check your API key in Settings"));
    }
  } catch (e) {
    setLoading(false);
    showError("Failed: " + e.message);
  }
});

// ── Ticket text ───────────────────────────────────────────────────────────────
// The textarea holds the Markdown; the view shows it formatted. Always change
// the ticket through setTicketText so both stay in step.
const ticketView = $("ticket-view");
const btnEditTicket = $("btn-edit-ticket");
const btnRestore = $("btn-restore");

function setTicketText(text) {
  resultTextarea.value = text;
  setEditingTicket(false);
}

function setEditingTicket(on) {
  resultTextarea.hidden = !on;
  ticketView.hidden = on;
  if (!on) ticketView.innerHTML = TicketUtils.markdownToHtml(resultTextarea.value); // escapes its input
  btnEditTicket.textContent = on ? "Done" : "Edit";
  btnEditTicket.setAttribute("aria-pressed", String(on));
  btnRestore.hidden = !state.previousTicket;
}

btnEditTicket.addEventListener("click", () => {
  const start = resultTextarea.hidden;
  setEditingTicket(start);
  if (start) resultTextarea.focus(); else saveTicketToHistory();
});

let ticketSaveTimer = null;
resultTextarea.addEventListener("input", () => {
  clearTimeout(ticketSaveTimer);
  ticketSaveTimer = setTimeout(() => { saveResult(); saveTicketToHistory(); }, 400);
});

// Keeps the Insights entry the same as what's on screen.
function saveTicketToHistory() {
  if (!state.historyId || !resultTextarea.value) return;
  chrome.runtime.sendMessage({ type: "HISTORY_SET_TICKET", id: state.historyId, ticket: resultTextarea.value }).catch(() => {});
}

// Call before replacing the ticket on screen, so it can be brought back.
function rememberTicket(next) {
  const current = resultTextarea.value;
  if (!current || current === next) return;
  state.previousTicket = { ticket: current, historyId: state.historyId, chatHistory: state.chatHistory };
}

// Swaps the two versions, so restoring can itself be undone.
btnRestore.addEventListener("click", () => {
  const previous = state.previousTicket;
  if (!previous) return;
  if (activeChatRefine) cancelChatRefine({ silent: true });
  rememberTicket(previous.ticket);
  state.historyId = previous.historyId;
  state.chatHistory = previous.chatHistory || [];
  setTicketText(previous.ticket);
  renderChatHistory();
  saveResult();
  saveTicketToHistory();
  showToast("Previous version restored", "success");
});

// ── Result ────────────────────────────────────────────────────────────────────
function showResult(ticket, historyId = null) {
  rememberTicket(ticket);
  setTicketText(ticket);
  state.historyId = historyId;
  state.chatHistory = []; // Clear chat history for fresh generation
  displayResultPanel();

  // Save the result so it persists across popup close/reopen
  saveResult();
}

// Show result panel when restoring from saved state
function showRestoredResult() {
  displayResultPanel();
}

// Common function to display the result panel UI
function displayResultPanel() {
  capturePanel.style.display = "none";
  resultPanel.classList.add("visible");
  ["step-1","step-2","step-3"].forEach(id => $( id).className = "step done");

  // Populate edit inputs with current values
  editNote.value = noteInput.value;
  editComponent.value = fieldComp.value;
  editSeverity.value = fieldSev.value;

  // Show/hide edit fields based on settings
  const editCompGroup = $("edit-component-group");
  const editSevGroup = $("edit-severity-group");
  if (editCompGroup) editCompGroup.style.display = state.enabledFields.includes("component") ? "block" : "none";
  if (editSevGroup) editSevGroup.style.display = state.enabledFields.includes("severity") ? "block" : "none";

  // Reset expanded state
  inputEditSection.classList.remove("expanded");

  // Render chat history
  renderChatHistory();

  // Show screenshot previews if there are screenshots
  const screenshotsContainer = $("result-screenshots");
  const screenshotsGrid = $("result-screenshots-grid");
  if (state.screenshots.length > 0) {
    screenshotsGrid.innerHTML = "";
    state.screenshots.forEach((src, i) => {
      // Create screenshot container with image and controls
      const screenshotContainer = document.createElement("div");
      screenshotContainer.className = "media-item";
      screenshotContainer.style.cssText = "display: inline-block; margin: 2px;";
      
      const img = document.createElement("img");
      img.decoding = "async";
      img.src = src;
      img.alt = `Screenshot ${i + 1}`;
      img.title = `Screenshot ${i + 1} - Click to copy`;
      img.style.cssText = "max-width: 110px; height: auto; border-radius: 4px; border: 1px solid var(--border); cursor: pointer; display: block;";
      img.addEventListener("click", () => copyImageToClipboard(src, i + 1));
      
      // Create edit button overlay
      const editBtn = document.createElement("button");
      editBtn.innerHTML = "✏️";
      editBtn.title = `Edit screenshot ${i + 1}`;
      editBtn.setAttribute("aria-label", `Edit screenshot ${i + 1}`);
      editBtn.style.cssText = `
        position: absolute;
        top: 4px;
        right: 4px;
        background: rgba(0,0,0,0.7);
        border: none;
        border-radius: 4px;
        color: white;
        font-size: 10px;
        padding: 2px 4px;
        cursor: pointer;
        opacity: 0;
        transition: opacity 0.2s;
      `;
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation(); // Prevent triggering image copy
        editScreenshotFromResult(i);
      });
      
      // Show edit button on hover
      screenshotContainer.addEventListener("mouseenter", () => {
        editBtn.style.opacity = "1";
      });
      screenshotContainer.addEventListener("mouseleave", () => {
        editBtn.style.opacity = "0";
      });
      
      // View button — opens the same preview modal as the capture grid,
      // with ←/→ to move between screenshots.
      const viewBtn = document.createElement("button");
      viewBtn.className = "result-shot-view";
      viewBtn.innerHTML = icons.eye;
      viewBtn.title = `View screenshot ${i + 1}`;
      viewBtn.setAttribute("aria-label", `View screenshot ${i + 1}`);
      viewBtn.addEventListener("click", (e) => {
        e.stopPropagation(); // Prevent triggering image copy
        showPreview(i);
      });

      screenshotContainer.appendChild(img);
      screenshotContainer.appendChild(viewBtn);
      screenshotContainer.appendChild(editBtn);
      screenshotContainer.appendChild(makeMediaCopyButton(`Copy screenshot ${i + 1}`, () => copyScreenshot(src, i + 1)));
      screenshotsGrid.appendChild(screenshotContainer);
    });
    screenshotsContainer.style.display = "block";
  } else {
    screenshotsContainer.style.display = "none";
  }

  syncResultMedia();
}

// Video/GIF in the result panel. Also called once recorded media finishes
// decoding after startup, since that can land after the panel is shown.
function syncResultMedia() {
  updateCopyAllButtons();
  if (!resultPanel.classList.contains("visible")) return;

  // Show video preview and controls if video is available
  if (resultVideo) {
    if (state.videoBlobUrl) {
      resultVideo.style.display = "block";
      resultVideoPlayer.src = state.videoBlobUrl;
    } else {
      resultVideo.style.display = "none";
    }
  }

  // Show GIF preview and controls if a GIF is available
  if (resultGif) {
    if (state.gifBlobUrl) {
      resultGif.style.display = "block";
      resultGifPlayer.src = state.gifBlobUrl;
    } else {
      resultGif.style.display = "none";
    }
  }
}

// ── Copying screenshots ──────────────────────────────────────────────────────
async function copyScreenshot(dataUrl, index) {
  await copyPng(await dataUrlToPngBlob(dataUrl));
  showToast(`Screenshot ${index} copied!`, "success");
}

async function copyAllScreenshots() {
  await copyPng(await createCompositeImage(state.screenshots));
  showToast(`${state.screenshots.length} screenshots copied as one image`, "success");
}

// "Copy all" appears once there are 2+ screenshots.
function updateCopyAllButtons() {
  for (const id of ["btn-copy-all-shots", "btn-result-copy-all-shots"]) {
    $(id).style.display = state.screenshots.length > 1 ? "inline-flex" : "none";
  }
}

for (const id of ["btn-copy-all-shots", "btn-result-copy-all-shots"]) {
  $(id).innerHTML = `${icons.copy}<span>Copy all</span>`;
  $(id).addEventListener("click", () => runCopy($(id), copyAllScreenshots));
}

// Clicking a result screenshot copies it too
async function copyImageToClipboard(dataUrl, index) {
  try {
    await copyScreenshot(dataUrl, index);
  } catch (err) {
    // Fallback: open image in new tab for manual copy
    showToast("Right-click the image and select 'Copy image'", "error");
  }
}

// Markdown → HTML for rich-text targets (e.g. Jira) lives in lib/ticket-utils.js.
const markdownToHtml = TicketUtils.markdownToHtml;

// "Copied" is the best local signal that a generated ticket was actually used.
function markHistoryCopied() {
  if (state.historyId) chrome.runtime.sendMessage({ type: "HISTORY_MARK_COPIED", id: state.historyId }).catch(() => {});
}

function showCopyFeedback(msg) {
  btnCopy.textContent = msg;
  btnCopy.classList.add("copied");
  setTimeout(() => { btnCopy.innerHTML = "⎘ Copy"; btnCopy.classList.remove("copied"); }, 2000);
}

btnCopy.addEventListener("click", async () => {
  try {
    const ticketText = TicketUtils.stripEmbeddedImages(resultTextarea.value);
    let textContent = ticketText;
    
    // Add attachment instructions to text content if we have media
    if (state.videoBlobUrl || state.gifBlobUrl) {
      textContent += '\n\n--- ATTACHMENTS ---\n';
      if (state.videoBlobUrl) {
        textContent += '🎬 1 screen recording (use download button below - cannot be pasted directly)\n';
      }
      if (state.gifBlobUrl) {
        textContent += '🎞️ 1 GIF recording (use download button below - cannot be pasted directly)\n';
      }
    }

    // Prepare clipboard items with multiple formats
    const clipboardItems = {};
    
    // Enhanced text content
    clipboardItems['text/plain'] = new Blob([textContent], { type: 'text/plain' });
    
    // Enhanced HTML version
    let htmlContent = markdownToHtml(ticketText);

    if (state.videoBlobUrl || state.gifBlobUrl) {
      htmlContent += '<br><br><strong>Attachments:</strong><br>';
      if (state.videoBlobUrl) {
        htmlContent += '🎬 1 screen recording (download separately)<br>';
      }
      if (state.gifBlobUrl) {
        htmlContent += '🎞️ 1 GIF recording (download separately)<br>';
      }
    }

    clipboardItems['text/html'] = new Blob([htmlContent], { type: 'text/html' });
    
    // Strategy: Create a composite image if multiple screenshots, or use single image
    if (state.screenshots.length === 1) {
      // Single screenshot - copy as-is
      try {
        // The clipboard only accepts PNG images — convert uploads (JPEG/WebP).
        clipboardItems['image/png'] = await dataUrlToPngBlob(state.screenshots[0]);
      } catch (err) {
        console.warn('Failed to include screenshot:', err);
      }
    } else if (state.screenshots.length > 1) {
      // Multiple screenshots - create a composite image
      try {
        const compositeBlob = await createCompositeImage(state.screenshots);
        clipboardItems['image/png'] = compositeBlob;
      } catch (err) {
        console.warn('Failed to create composite image, using first screenshot:', err);
        try {
          clipboardItems['image/png'] = await dataUrlToPngBlob(state.screenshots[0]);
        } catch (err2) {
          console.warn('Failed to include any screenshot:', err2);
        }
      }
    }

    // Write everything to clipboard in one operation
    await navigator.clipboard.write([new ClipboardItem(clipboardItems)]);

    showCopyFeedback("✓ Copied!");
    markHistoryCopied();
    
    let toastMessage = "Ticket copied to clipboard!";
    if (state.screenshots.length === 1) {
      toastMessage = "Ticket + screenshot copied!";
    } else if (state.screenshots.length > 1) {
      toastMessage = `Ticket + composite image (${state.screenshots.length} screenshots) copied!`;
    }
    if (state.videoBlobUrl || state.gifBlobUrl) {
      toastMessage += " Use download button for video/GIF.";
    }

    showToast(toastMessage, "success");

  } catch (err) {
    console.error('Clipboard copy failed:', err);
    // Fallback to plain text copy
    let fallbackText = TicketUtils.stripEmbeddedImages(resultTextarea.value);
    if (state.videoBlobUrl || state.gifBlobUrl) {
      fallbackText += '\n\n--- ATTACHMENTS ---\n';
      if (state.videoBlobUrl) fallbackText += '🎬 1 screen recording (use download button)\n';
      if (state.gifBlobUrl) fallbackText += '🎞️ 1 GIF recording (use download button)\n';
    }

    await navigator.clipboard.writeText(fallbackText);
    showCopyFeedback("✓ Copied!");
    markHistoryCopied();
    showToast("Ticket copied! Click screenshots individually or use download button for video/GIF.", "warning");
  }
});

btnRegen.addEventListener("click", () => {
  if (activeChatRefine) cancelChatRefine({ silent: true }); // its reply would overwrite the new ticket
  inputEditSection.classList.remove("expanded");
  // The current ticket stays on screen until the new one arrives
  btnGenerate.click();
});

// ── Input Edit Section Toggle ─────────────────────────────────────────────────
inputEditToggle.addEventListener("click", () => {
  inputEditSection.classList.toggle("expanded");
});

// ── Regenerate from Edit Section ──────────────────────────────────────────────
// Generation is asynchronous (GENERATE_TICKET replies with a generationId, and the
// ticket arrives later via GENERATION_COMPLETE/polling), so rather than awaiting a
// ticket here, copy the edited inputs into the main form and reuse the same
// generate path as the "↺ redo" button — loading bar, cancel, and background
// completion while the popup is closed all keep working.
btnRegenEdit.addEventListener("click", () => {
  const hasScreenshots = state.screenshots.length > 0;
  const hasNotes = editNote.value.trim().length > 0;
  if (!hasScreenshots && !hasNotes) {
    showToast("Add a description or screenshot first", "error");
    return;
  }

  // Update main inputs from edit fields
  noteInput.value = editNote.value;
  fieldComp.value = editComponent.value;
  fieldSev.value = editSeverity.value;
  saveSession();
  updateNoteInputClear();
  updateGenerateBtn();
  btnRegen.click();
});

btnReset.addEventListener("click", async () => {
  const confirmed = await showConfirmDialog(
    "Start New Report?",
    "This will clear all screenshots, notes, and the generated ticket. This cannot be undone.",
    "Clear All"
  );
  if (!confirmed) return;

  state.screenshots = [];
  state.hasRestoredResult = false;
  state.chatHistory = [];
  if (state.videoBlobUrl) {
    URL.revokeObjectURL(state.videoBlobUrl);
    state.videoBlobUrl = null;
  }
  if (state.gifBlobUrl) {
    URL.revokeObjectURL(state.gifBlobUrl);
    state.gifBlobUrl = null;
  }
  // Clear video/GIF recording data
  chrome.storage.local.remove(VIDEO_RECORDING_KEY);
  chrome.storage.local.remove(GIF_RECORDING_KEY);
  noteInput.value = ""; fieldComp.value = ""; fieldSev.value = "Medium";
  state.previousTicket = null;
  setTicketText("");
  clearSession();
  state.historyId = null;
  // Starting over abandons any refine still running.
  if (activeNoteRefine) cancelNoteRefine({ silent: true });
  if (activeChatRefine) cancelChatRefine({ silent: true });
  resultPanel.classList.remove("visible");
  capturePanel.style.display = "block";
  syncNoteInput(); // shrink back to empty size + hide clear button
  $("result-screenshots").style.display = "none";
  if (resultVideo) resultVideo.style.display = "none";
  if (resultGif) resultGif.style.display = "none";
  chatHistory.innerHTML = "";

  // Reset video UI
  if (state.videoRecordingEnabled && btnRecord) {
    btnRecord.style.display = "block";
  }

  // Reset GIF UI
  btnGif.style.display = "block";

  renderGrid(); updateGenerateBtn(); clearError();
  showToast("Bug report cleared", "info");
});

// ── Auth badge → open settings ────────────────────────────────────────────────
authBadge.addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("settings.html") });
});

// ── Helpers ───────────────────────────────────────────────────────────────────
// Sync user edits back to content script's finalTranscript during recording,
// from whichever field is being dictated into.
async function syncTranscriptToContentScript() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;
    const field = state.micTarget === "chat" ? chatInput : noteInput;
    chrome.tabs.sendMessage(tab.id, {
      type: "SYNC_TRANSCRIPT",
      text: field.value + " "
    });
  } catch (e) { /* ignore */ }
}

chatInput.addEventListener("input", () => {
  if (state.isListening && state.micTarget === "chat" && !state.isTranscriptUpdate) {
    syncTranscriptToContentScript();
  }
});

function setLoading(on) {
  state.isLoading = on;
  btnGenerate.disabled = on;
  // Nothing that would change or clear the ticket while its replacement is written
  [btnRegen, btnRegenEdit, btnReset, btnEditTicket, btnImprove, btnRestore].forEach((b) => { b.disabled = on; });
  if (on && !resultTextarea.hidden) setEditingTicket(false);
  updateActionBar();
  loadingBar.classList.toggle("visible", on);
  loadingText.classList.toggle("visible", on);
  btnCancelGenerate.style.display = on ? "block" : "none";
  btnGenerate.innerHTML = on ? `<span>⏳</span> Generating…` : `<span>✨</span> Generate Ticket`;
}

btnCancelGenerate.addEventListener("click", async () => {
  if (!state.currentGenerationId) return;
  btnCancelGenerate.disabled = true;
  try {
    await chrome.runtime.sendMessage({ type: "CANCEL_GENERATION", generationId: state.currentGenerationId });
  } catch (e) { /* ignore */ }
  if (pollingInterval) {
    clearInterval(pollingInterval);
    pollingInterval = null;
  }
  state.currentGenerationId = null;
  setLoading(false);
  btnCancelGenerate.disabled = false;
  showToast("Ticket generation cancelled", "info");
});
function openSettings() {
  chrome.tabs.create({ url: chrome.runtime.getURL("settings.html") });
}

// Key problems are fixed in Settings, so those errors come with a button to it.
function showError(msg, { settings = /api[ _-]?key|unauthori[sz]ed|authentication/i.test(msg) } = {}) {
  errorBox.textContent = msg;
  if (settings) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "error-action";
    b.textContent = "Open Settings";
    b.addEventListener("click", openSettings);
    errorBox.appendChild(b);
  }
  errorBox.classList.add("visible");
  updateActionBar();
}
function clearError() { errorBox.classList.remove("visible"); errorBox.textContent = ""; updateActionBar(); }

// Over a finished ticket the bar is hidden unless it has something to say.
function updateActionBar() {
  $("action-bar").classList.toggle("active", state.isLoading || errorBox.classList.contains("visible"));
}

// Update clear button visibility based on note input content
function updateNoteInputClear() {
  if (noteInput.value.trim()) {
    noteInputWrap.classList.add("has-text");
  } else {
    noteInputWrap.classList.remove("has-text");
  }
}

// ── Toast Notifications ──────────────────────────────────────────────────────
function showToast(message, type = "info", duration = 3000) {
  const container = $("toast-container");
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.add("hiding");
    setTimeout(() => toast.remove(), 200);
  }, duration);
}

// ── Confirmation Dialog ──────────────────────────────────────────────────────
// Resolves true (confirm), false (cancel button) or null (dismissed with Esc).
let dialogResolve = null;
let dialogReturnFocus = null;

function showConfirmDialog(title, message, confirmText = "Confirm", cancelText = "Cancel") {
  return new Promise((resolve) => {
    dialogResolve = resolve;
    dialogReturnFocus = document.activeElement;
    $("dialog-title").textContent = title;
    $("dialog-message").textContent = message;
    $("dialog-confirm").textContent = confirmText;
    $("dialog-cancel").textContent = cancelText;
    $("dialog-overlay").classList.add("visible");
    $("dialog-cancel").focus(); // the safe choice: most of these delete something
  });
}

function closeDialog(answer) {
  $("dialog-overlay").classList.remove("visible");
  if (dialogReturnFocus?.isConnected) dialogReturnFocus.focus({ preventScroll: true });
  dialogResolve?.(answer);
  dialogResolve = null;
}

$("dialog-cancel").addEventListener("click", () => closeDialog(false));
$("dialog-confirm").addEventListener("click", () => closeDialog(true));
$("dialog-overlay").addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault(); // Esc would otherwise close the whole popup
    closeDialog(null);
  } else if (e.key === "Tab") {
    e.preventDefault();
    (document.activeElement === $("dialog-cancel") ? $("dialog-confirm") : $("dialog-cancel")).focus();
  }
});

// ── Image Preview Modal ──────────────────────────────────────────────────────
let previewIndex = 0;

function showPreview(index) {
  if (state.screenshots.length === 0) return;
  previewIndex = index;
  $("preview-modal").classList.remove("single");
  showPreviewElement("image");
  updatePreview();
  $("preview-modal").classList.add("visible");
}

// Show one standalone item (the recorded GIF or video) in the same modal — no
// prev/next navigation, and the counter slot shows a caption instead.
function showMediaPreview(src, caption, kind = "image") {
  $("preview-modal").classList.add("single");
  showPreviewElement(kind);
  $("preview-counter").textContent = caption;
  if (kind === "video") {
    const video = $("preview-video");
    video.src = src;
    video.currentTime = 0;
    video.play().catch(() => { /* autoplay blocked or not ready — controls still work */ });
  } else {
    $("preview-image").src = src;
    $("preview-image").alt = caption;
  }
  $("preview-modal").classList.add("visible");
}

// Only one of <img>/<video> is shown at a time; hiding the video also stops it.
function showPreviewElement(kind) {
  $("preview-image").style.display = kind === "image" ? "" : "none";
  $("preview-video").style.display = kind === "video" ? "" : "none";
  if (kind !== "video") stopPreviewVideo();
}

function stopPreviewVideo() {
  const video = $("preview-video");
  video.pause();
  // Drop the source so audio can't keep playing behind the popup after closing
  video.removeAttribute("src");
  video.load();
}

// Every close path (✕, Esc, backdrop) goes through here so video always stops.
function closePreview() {
  $("preview-modal").classList.remove("visible");
  stopPreviewVideo();
}

$("preview-video").addEventListener("error", () => {
  // Ignore the (async) error fired by load() after stopPreviewVideo() removed src
  if (!$("preview-video").getAttribute("src")) return;
  closePreview();
  showToast("Couldn't play the video — try downloading it instead", "error");
});

function isSinglePreview() {
  return $("preview-modal").classList.contains("single");
}

function updatePreview() {
  $("preview-image").src = state.screenshots[previewIndex];
  $("preview-counter").textContent = `${previewIndex + 1} / ${state.screenshots.length}`;
}

$("preview-modal").addEventListener("click", (e) => {
  if (e.target === $("preview-modal")) closePreview();
});

$("preview-close").addEventListener("click", closePreview);

$("preview-prev").addEventListener("click", (e) => {
  e.stopPropagation();
  if (isSinglePreview()) return; // arrow keys still call .click() on the hidden buttons
  previewIndex = (previewIndex - 1 + state.screenshots.length) % state.screenshots.length;
  updatePreview();
});

$("preview-next").addEventListener("click", (e) => {
  e.stopPropagation();
  if (isSinglePreview()) return;
  previewIndex = (previewIndex + 1) % state.screenshots.length;
  updatePreview();
});

// Keyboard navigation for preview
document.addEventListener("keydown", (e) => {
  if ($("preview-modal").classList.contains("visible")) {
    if (e.key === "Escape") { e.preventDefault(); closePreview(); }
    if (e.key === "ArrowLeft") $("preview-prev").click();
    if (e.key === "ArrowRight") $("preview-next").click();
  }
});

// ── Chat with AI ──────────────────────────────────────────────────────────────
function renderChatHistory() {
  chatHistory.innerHTML = "";
  state.chatHistory.forEach(msg => {
    const div = document.createElement("div");
    div.className = `chat-message ${msg.role}`;
    div.textContent = msg.content;
    chatHistory.appendChild(div);
  });
  // Scroll to bottom
  chatHistory.scrollTop = chatHistory.scrollHeight;
}

// While a chat refine runs, the send button is a stop button.
function setChatRefining(on) {
  btnImprove.classList.toggle("stop", on);
  btnImprove.innerHTML = on ? '<span aria-hidden="true">■</span>' : "<span>↑</span>";
  btnImprove.title = on ? "Stop refining" : "Send feedback to AI";
  btnImprove.setAttribute("aria-label", on ? "Stop refining" : "Send feedback to AI");
}

function cancelChatRefine({ silent = false } = {}) {
  const run = activeChatRefine;
  if (!run || run.cancelled) return;
  run.cancelled = true;
  chrome.runtime.sendMessage({ type: "CANCEL_REQUEST", requestId: run.requestId }).catch(() => {});
  activeChatRefine = null;
  // Take the unanswered message back out of the conversation and return it to
  // the input, so it can be edited or re-sent. The ticket is unchanged.
  setChatRefining(false);
  if (silent) return;
  const last = state.chatHistory[state.chatHistory.length - 1];
  if (last && last.role === "user" && last.content === run.feedback) state.chatHistory.pop();
  renderChatHistory();
  if (!chatInput.value.trim()) chatInput.value = run.feedback;
  showToast("Refining cancelled — ticket unchanged", "info");
}

btnImprove.addEventListener("click", async () => {
  if (activeChatRefine) { cancelChatRefine(); return; }
  await stopChatDictation(); // words after Send must not refill the box
  const feedback = chatInput.value.trim();
  if (!feedback) return;
  if (!resultTextarea.value) return;

  // Snapshot history *before* adding this message — background sends `feedback`
  // separately as NEW FEEDBACK, so including it here would duplicate it in the prompt.
  const priorHistory = state.chatHistory.slice();

  // Add user message to chat
  state.chatHistory.push({ role: "user", content: feedback });
  renderChatHistory();
  chatInput.value = "";

  const run = { requestId: newRequestId("chat"), cancelled: false, feedback };
  activeChatRefine = run;
  setChatRefining(true);

  try {
    const res = await chrome.runtime.sendMessage({
      type: "IMPROVE_TICKET",
      requestId: run.requestId,
      payload: {
        currentTicket: resultTextarea.value,
        feedback,
        chatHistory: priorHistory,
        screenshots: state.screenshots,
        historyId: state.historyId
      }
    });

    if (run.cancelled || res?.cancelled) return; // stopped — ignore late replies

    if (res?.ok && res.ticket) {
      // Add AI response to chat
      state.chatHistory.push({ role: "ai", content: "Ticket updated ✓" });
      renderChatHistory();

      // Update ticket; the version before this change can be restored
      rememberTicket(res.ticket);
      setTicketText(res.ticket);
      saveResult();
      announceTicket(res.truncated, "Ticket improved!");
    } else {
      state.chatHistory.push({ role: "ai", content: "Error: " + (res?.error || "Failed") });
      renderChatHistory();
      showToast("Error: " + (res?.error || "Failed"), "error");
    }
  } catch (e) {
    if (run.cancelled) return;
    state.chatHistory.push({ role: "ai", content: "Error: " + e.message });
    renderChatHistory();
    showToast("Error: " + e.message, "error");
  } finally {
    if (activeChatRefine === run) {
      activeChatRefine = null;
      setChatRefining(false);
    }
  }
});

// Allow Enter to send (Shift+Enter for newline). Enter never stops a running
// refine — only an explicit click on the stop button does.
chatInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    if (!activeChatRefine) btnImprove.click();
  }
});

init();

// Note: Video trimming functionality moved to recorder.js screen for better UX
