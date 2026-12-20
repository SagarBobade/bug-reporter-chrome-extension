// lib/dom-utils.js — browser-side helpers shared by the popup, the batch page and
// the history page (image conversion, clipboard, page environment, downloads).
// Classic script: functions are globals. Needs lib/ticket-utils.js loaded first.

// ── Images ────────────────────────────────────────────────────────────────────
// Captures are PNG, but uploads can be JPEG/WebP/GIF. The clipboard accepts only
// PNG images, so everything is normalised to PNG on the way in (upload) and on
// the way out (copy, for sessions saved before this conversion existed).
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not read image"));
    img.src = src;
  });
}

async function toPngDataUrl(dataUrl) {
  if (TicketUtils.parseDataUrl(dataUrl).mimeType === "image/png") return dataUrl;
  const img = await loadImage(dataUrl);
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext("2d").drawImage(img, 0, 0);
  return canvas.toDataURL("image/png");
}

async function dataUrlToPngBlob(dataUrl) {
  const png = await toPngDataUrl(dataUrl);
  const res = await fetch(png);
  return res.blob();
}

// Small JPEG preview for the history list (~240px wide, a few KB).
async function makeThumbnail(dataUrl, width = 240) {
  if (!dataUrl) return "";
  try {
    const img = await loadImage(dataUrl);
    const scale = Math.min(1, width / img.naturalWidth);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.7);
  } catch (e) {
    return "";
  }
}

// Several screenshots stacked into one labelled PNG, for pasting into trackers
// that accept one image per paste.
async function createCompositeImage(screenshots) {
  const images = await Promise.all(screenshots.map(loadImage));
  const padding = 10;
  const headerHeight = 30;
  const maxWidth = Math.max(...images.map((img) => img.width));
  const totalHeight = images.reduce((sum, img) => sum + img.height, 0);

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  canvas.width = maxWidth + padding * 2;
  canvas.height = totalHeight + padding * (images.length + 1) + headerHeight * images.length;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  let y = padding;
  images.forEach((img, index) => {
    ctx.fillStyle = "#333333";
    ctx.font = "16px Arial, sans-serif";
    ctx.fillText(`Screenshot ${index + 1}`, padding, y + 20);
    y += headerHeight;
    ctx.drawImage(img, Math.max(0, (canvas.width - img.width) / 2), y);
    y += img.height + padding;
  });

  return canvasToPngBlob(canvas);
}

function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(
    (blob) => (blob ? resolve(blob) : reject(new Error("The image is too large to copy"))), "image/png"));
}

// One PNG for the clipboard: the screenshot itself, or a composite of several.
async function screenshotsToClipboardImage(screenshots) {
  if (!screenshots || !screenshots.length) return null;
  try {
    return screenshots.length === 1
      ? await dataUrlToPngBlob(screenshots[0])
      : await createCompositeImage(screenshots);
  } catch (e) {
    console.warn("BugReporter: could not prepare clipboard image:", e);
    return null;
  }
}

// ── Clipboard ─────────────────────────────────────────────────────────────────
async function copyPng(blob) {
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

// Runs a copy action for `btn`: ignores clicks while it works, shows ✓ when done.
async function runCopy(btn, onCopy) {
  if (btn.disabled || btn.classList.contains("copied")) return;
  const idle = btn.innerHTML;
  btn.disabled = true;
  try {
    await onCopy();
    btn.classList.add("copied");
    const icon = btn.querySelector("svg");
    if (icon) icon.outerHTML = icons.check;
    setTimeout(() => { btn.innerHTML = idle; btn.classList.remove("copied"); }, 1500);
  } catch (e) {
    console.warn("BugReporter: copy failed:", e);
    showToast("Couldn't copy: " + e.message, "error");
  } finally {
    btn.disabled = false;
  }
}

// The copy icon at the bottom right of a screenshot. Its parent
// needs class "media-item" (styles.css), which reveals it on hover and focus.
function makeMediaCopyButton(label, onCopy) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "media-copy";
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.innerHTML = icons.copy;
  btn.addEventListener("click", (e) => {
    e.stopPropagation(); // the screenshot itself has a click action
    runCopy(btn, onCopy);
  });
  return btn;
}

// Writes plain text + HTML (+ optional PNG) in one item. Falls back to plain text
// when the rich write is refused. Returns { rich, withImage }.
async function copyTicketRich({ text, html, image }) {
  try {
    const items = {
      "text/plain": new Blob([text], { type: "text/plain" }),
      "text/html": new Blob([html ?? TicketUtils.markdownToHtml(text)], { type: "text/html" })
    };
    if (image) items["image/png"] = image;
    await navigator.clipboard.write([new ClipboardItem(items)]);
    return { rich: true, withImage: !!image };
  } catch (e) {
    await navigator.clipboard.writeText(text);
    return { rich: false, withImage: false };
  }
}

// ── Page environment ──────────────────────────────────────────────────────────
// Reads screen/viewport/browser/OS from the inspected tab itself. Extension pages
// and the service worker can't see the page's screen, so this runs in the tab.
// Restricted pages (chrome://, Web Store) can't be scripted → "Unknown".
async function getPageEnvironment(tabId) {
  const unknown = { screenInfo: "Unknown", browser: "", os: "" };
  try {
    if (!tabId) {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      tabId = tab?.id;
    }
    if (!tabId) return unknown;
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      func: async () => {
        let hints = null;
        try {
          if (navigator.userAgentData?.getHighEntropyValues) {
            hints = await navigator.userAgentData.getHighEntropyValues(["platformVersion", "fullVersionList"]);
            hints = { platform: hints.platform, platformVersion: hints.platformVersion, fullVersionList: hints.fullVersionList, brands: hints.brands };
          }
        } catch (e) { /* hints are optional */ }
        return {
          ua: navigator.userAgent,
          hints,
          screenWidth: screen.width,
          screenHeight: screen.height,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          devicePixelRatio: window.devicePixelRatio
        };
      }
    });
    const env = injection?.result;
    if (!env) return unknown;
    const { browser, os } = TicketUtils.parseBrowserInfo(env.ua, env.hints);
    return { screenInfo: TicketUtils.formatScreenInfo(env), browser, os };
  } catch (e) {
    console.warn("BugReporter: could not read page environment:", e);
    return unknown;
  }
}

// ── Files ─────────────────────────────────────────────────────────────────────
function downloadTextFile(filename, text, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Jira/Sheets/Excel-friendly CSV (BOM so Excel reads UTF-8).
function downloadCsv(filename, csv) {
  downloadTextFile(filename, "﻿" + csv, "text/csv;charset=utf-8");
}

function formatDateTime(ts) {
  return new Date(ts).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

// ── Milestone celebration ─────────────────────────────────────────────────────
// Shown once per milestone (50, 100, 250, 500, …) after a ticket reaches it.
// Everything is local: the count never leaves the browser, and sharing only
// ever includes the number — never ticket content.

// Store links use this extension's own ID, which in a store install is the
// listing's ID. (An unpacked dev build has a different ID, so links 404 there.)
function storeLinks() {
  const base = `https://chromewebstore.google.com/detail/${chrome.runtime.id}`;
  return {
    listing: base,
    reviews: `${base}/reviews`,
    support: `${base}/support`,
    linkedInShare: `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(base)}`
  };
}

let milestoneStylesAdded = false;
function addMilestoneStyles() {
  if (milestoneStylesAdded) return;
  milestoneStylesAdded = true;
  const style = document.createElement("style");
  style.textContent = `
    .milestone-card { position: relative; margin: 10px 0; padding: 14px 14px 12px; border-radius: calc(10px * var(--round));
      border: var(--bw) solid rgba(250, 204, 21, 0.45); background: linear-gradient(135deg, color-mix(in srgb, var(--accent) 22%, transparent), rgba(236,72,153,.14));
      color: var(--text); font-family: var(--font-ui); }
    .milestone-card h3 { font-size: 16px; font-weight: 700; margin: 0 24px 4px 0; line-height: 1.3; }
    .milestone-card p { font-size: 12px; line-height: 1.5; color: var(--text-soft); margin: 0 0 10px; }
    .milestone-actions { display: flex; flex-wrap: wrap; gap: 6px; }
    .milestone-actions button { font: 500 11px/1 inherit; padding: 7px 10px; border-radius: calc(6px * var(--round)); cursor: pointer;
      border: var(--bw) solid var(--border-strong); background: var(--surface); color: var(--text); }
    .milestone-actions button.primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
    .milestone-actions button:hover, .milestone-actions button:focus-visible { border-color: var(--accent-text); outline: none; }
    .milestone-close { position: absolute; top: 8px; right: 8px; width: 24px; height: 24px; border: none; border-radius: calc(6px * var(--round));
      background: transparent; color: var(--text-soft); cursor: pointer; font-size: 13px; }
    .milestone-close:hover, .milestone-close:focus-visible { background: color-mix(in srgb, var(--text) 8%, transparent); color: var(--text); outline: none; }
    .confetti-layer { position: fixed; inset: 0; pointer-events: none; overflow: hidden; z-index: 99999; }
    .confetti-piece { position: absolute; top: -12px; width: 7px; height: 11px; border-radius: 2px; opacity: .95;
      animation: confetti-fall var(--dur) cubic-bezier(.2,.6,.4,1) forwards; }
    @keyframes confetti-fall { to { transform: translate(var(--dx), 110vh) rotate(var(--rot)); opacity: .9; } }
  `;
  document.head.appendChild(style);
}

function burstConfetti() {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const colors = ["#EF4444", "#F97316", "#FACC15", "#22C55E", "#14B8A6", "#3B82F6", "#8B5CF6", "#EC4899"];
  const layer = document.createElement("div");
  layer.className = "confetti-layer";
  layer.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 48; i++) {
    const p = document.createElement("span");
    p.className = "confetti-piece";
    p.style.left = `${Math.random() * 100}%`;
    p.style.background = colors[i % colors.length];
    p.style.setProperty("--dx", `${(Math.random() - 0.5) * 160}px`);
    p.style.setProperty("--rot", `${(Math.random() * 2 - 1) * 720}deg`);
    p.style.setProperty("--dur", `${1.2 + Math.random() * 0.9}s`);
    p.style.animationDelay = `${Math.random() * 0.25}s`;
    layer.appendChild(p);
  }
  document.body.appendChild(layer);
  setTimeout(() => layer.remove(), 2600);
}

// Renders the card into `slot` (emptied first). `copied` is optional.
// Any action or the close button marks the milestone as seen.
function showMilestoneCard(slot, { milestone, copied = 0 }) {
  if (!slot || !milestone) return;
  addMilestoneStyles();
  const links = storeLinks();
  const markSeen = () => chrome.runtime.sendMessage({ type: "MILESTONE_SEEN" }).catch(() => {});
  const open = (url) => { markSeen(); chrome.tabs.create({ url }); };

  const card = document.createElement("section");
  card.className = "milestone-card";
  card.setAttribute("role", "status");

  const close = document.createElement("button");
  close.className = "milestone-close";
  close.textContent = "✕";
  close.title = "Not now";
  close.setAttribute("aria-label", "Dismiss");
  close.addEventListener("click", () => { markSeen(); card.remove(); });

  const h = document.createElement("h3");
  h.textContent = `🎉 ${milestone} bug reports!`;
  const p = document.createElement("p");
  p.textContent = `You've generated ${milestone} tickets with BugReporter` +
    (copied ? `, and copied or exported ${copied} of the ones in your history` : "") +
    ". If it's saving you time, a share or a review helps other testers find it.";

  const actions = document.createElement("div");
  actions.className = "milestone-actions";
  const button = (label, onClick, primary = false) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    if (primary) b.className = "primary";
    b.addEventListener("click", onClick);
    actions.appendChild(b);
    return b;
  };
  button("Share on LinkedIn", () => open(links.linkedInShare), true);
  const copyBtn = button("Copy post text", async () => {
    try {
      await navigator.clipboard.writeText(TicketUtils.milestonePostText(milestone, links.listing));
      copyBtn.textContent = "✓ Copied";
      markSeen();
    } catch (e) {
      copyBtn.textContent = "Couldn't copy";
    }
  });
  button("Rate on Chrome Web Store", () => open(links.reviews));
  button("Send a suggestion", () => open(links.support));
  button("Not now", () => { markSeen(); card.remove(); });

  card.append(close, h, p, actions);
  slot.replaceChildren(card);
  burstConfetti();
}

// Shows the pending celebration, if any (e.g. reached while the popup was closed).
async function showPendingMilestone(slot) {
  try {
    const r = await chrome.storage.local.get(["bugReporterMilestones", "bugReporterHistory"]);
    const milestone = r.bugReporterMilestones?.pending;
    if (!milestone || slot.querySelector(".milestone-card")) return;
    const copied = (r.bugReporterHistory || []).filter((e) => e.copiedAt).length;
    showMilestoneCard(slot, { milestone, copied });
  } catch (e) { /* storage unavailable — skip the celebration */ }
}
