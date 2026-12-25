// tour.js — the popup's quick tour and "?" help menu.
// The tour opens by itself on an empty popup (maybeStartTour, called at the end of
// popup.js init) until the user finishes or dismisses it. After that it's only in
// the help menu.

const TOUR_SEEN_KEY = "bugReporterTourSeen";

// Steps whose target isn't on screen are skipped, so a replay over a finished
// ticket explains that screen instead of the capture one.
function tourSteps() {
  const steps = [
    { target: ".capture-btn-grid", title: "Capture the problem",
      text: "Take a screenshot, mark it up, upload an image, or record your screen." },
    { target: ".voice-row", title: "Say what went wrong",
      text: "Type it or use the mic. A rough note is fine: the AI tidies it up." },
    { target: "#btn-generate", title: "Get your ticket",
      text: "The AI writes the steps, expected result and actual result. Copy it into Jira, Linear or any tracker." },
    { target: "#btn-batch", title: "Found several bugs?",
      text: "Paste or dictate a list and get a separate ticket for each one." },
    { target: "#btn-copy", title: "Copy your ticket",
      text: "Copies the text and your screenshots, ready to paste into your tracker." },
    { target: ".chat-input-row", title: "Want to change something?",
      text: "Tell the AI what to fix, for example “make it shorter”. You can dictate it too." },
    { target: "#btn-reset", title: "Next bug",
      text: "Start a new report here. It clears this one, so copy your ticket first." }
  ].filter((s) => document.querySelector(s.target)?.getClientRects().length);

  steps.push(state.isAuthenticated
    ? { target: "#btn-help", title: "You’re all set",
        text: "Click ? to see this tour again. Ticket sections, voice language and more are in Settings." }
    : { target: "#auth-badge", title: "Last step: add your AI key",
        text: "BugReporter uses your own key from Gemini, OpenAI, Claude or xAI. It stays on this device. To see this tour again, click ?.",
        action: { label: "Add my key", run: () => chrome.tabs.create({ url: chrome.runtime.getURL("settings.html") }) } });
  return steps;
}

let tour = null; // { steps, index, root, returnFocus } while open

function startTour() {
  if (tour) return;
  const root = document.createElement("div");
  root.className = "tour";
  root.innerHTML = `
    <div class="tour-spot"></div>
    <div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-text">
      <div class="tour-count" id="tour-count"></div>
      <h2 id="tour-title"></h2>
      <p id="tour-text"></p>
      <div class="tour-actions">
        <button type="button" class="tour-skip"></button>
        <span class="tour-gap"></span>
        <button type="button" class="tour-back">Back</button>
        <button type="button" class="tour-next"></button>
      </div>
    </div>`;
  document.body.appendChild(root);
  tour = { steps: tourSteps(), index: 0, root, returnFocus: document.activeElement };
  root.querySelector(".tour-skip").addEventListener("click", endTour);
  root.querySelector(".tour-back").addEventListener("click", () => showTourStep(tour.index - 1));
  root.querySelector(".tour-next").addEventListener("click", advanceTour);
  document.addEventListener("keydown", onTourKey, true);
  window.addEventListener("resize", placeTour);
  window.addEventListener("scroll", placeTour);
  showTourStep(0);
}

function endTour() {
  if (!tour) return;
  const { root, returnFocus } = tour;
  tour = null;
  root.remove();
  // Done, Skip, Later and Esc all count. Closing the popup mid-tour doesn't get
  // here, so the tour starts again from the first step next time.
  chrome.storage.local.set({ [TOUR_SEEN_KEY]: true });
  document.removeEventListener("keydown", onTourKey, true);
  window.removeEventListener("resize", placeTour);
  window.removeEventListener("scroll", placeTour);
  window.scrollTo(0, 0);
  if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
}

function advanceTour() {
  const { action } = tour.steps[tour.index];
  if (tour.index < tour.steps.length - 1) { showTourStep(tour.index + 1); return; }
  endTour();
  action?.run();
}

function showTourStep(index) {
  tour.index = index;
  const { steps, root } = tour;
  // The key check can finish while the tour is open, so the last step is rebuilt
  if (index === steps.length - 1) steps[index] = tourSteps().at(-1);
  const step = steps[index];
  const last = index === steps.length - 1;
  const el = (s) => root.querySelector(s);

  el(".tour-count").textContent = `${index + 1} of ${steps.length}`;
  el("#tour-title").textContent = step.title;
  el("#tour-text").textContent = step.text;
  el(".tour-back").hidden = index === 0;
  el(".tour-skip").textContent = last ? "Later" : "Skip tour";
  el(".tour-skip").hidden = last && !step.action;
  el(".tour-next").textContent = last ? (step.action?.label || "Done") : "Next";

  document.querySelector(step.target).scrollIntoView({ block: "center" });
  placeTour();
  el(".tour-next").focus({ preventScroll: true });
}

// Highlights the target and puts the card on whichever side has room for it.
function placeTour() {
  if (!tour) return;
  const target = document.querySelector(tour.steps[tour.index].target)?.getBoundingClientRect();
  if (!target) return;
  const pad = 5;
  const gap = 10;
  const spot = tour.root.querySelector(".tour-spot");
  const card = tour.root.querySelector(".tour-card");
  Object.assign(spot.style, {
    left: `${target.left - pad}px`, top: `${target.top - pad}px`,
    width: `${target.width + pad * 2}px`, height: `${target.height + pad * 2}px`
  });
  const h = card.offsetHeight;
  const below = target.bottom + pad + gap;
  const above = target.top - pad - gap - h;
  const fitsBelow = below + h <= window.innerHeight - 8;
  const top = fitsBelow || above < 8 ? Math.min(below, window.innerHeight - h - 8) : above;
  card.style.top = `${Math.max(8, top)}px`;
}

function onTourKey(e) {
  if (e.key === "Escape") {
    e.preventDefault(); // Esc would otherwise close the whole popup
    e.stopPropagation();
    endTour();
  } else if (e.key === "ArrowRight" && tour.index < tour.steps.length - 1) {
    showTourStep(tour.index + 1);
  } else if (e.key === "ArrowLeft" && tour.index > 0) {
    showTourStep(tour.index - 1);
  } else if (e.key === "Tab") {
    // Keep keyboard focus inside the card
    const buttons = [...tour.root.querySelectorAll("button")].filter((b) => !b.hidden);
    const i = buttons.indexOf(document.activeElement);
    e.preventDefault();
    buttons[(i + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus();
  }
}

// Until it's been finished or dismissed, and never over a report in progress: it
// waits for the next time the popup opens empty.
async function maybeStartTour() {
  const busy = mediaCount() > 0 || noteInput.value.trim() || state.isListening || btnGif.disabled ||
    resultPanel.classList.contains("visible") || state.isLoading;
  if (busy || tour) return;
  const r = await chrome.storage.local.get(TOUR_SEEN_KEY);
  if (r[TOUR_SEEN_KEY]) return;
  startTour();
}

// ── Help menu ─────────────────────────────────────────────────────────────────
const btnHelp = document.getElementById("btn-help");
const helpMenu = document.getElementById("help-menu");

const HELP_HOVER_MS = 1000;
const HELP_LEAVE_MS = 300; // time to cross the gap between the icon and the menu
let helpTimer = null;
let helpByHover = false; // opened by hovering, so it closes when the mouse leaves

function setHelpMenu(open, byHover = false) {
  clearTimeout(helpTimer);
  helpByHover = open && byHover;
  helpMenu.hidden = !open;
  btnHelp.setAttribute("aria-expanded", String(open));
  // Hovering must not take the cursor out of the description box
  if (open && !byHover) document.getElementById("btn-tour").focus();
}

// A click on a menu that hovering opened keeps it open instead of closing it
btnHelp.addEventListener("click", () => setHelpMenu(helpMenu.hidden || helpByHover));
btnHelp.addEventListener("pointerenter", (e) => {
  if (e.pointerType !== "mouse" || !helpMenu.hidden) return;
  clearTimeout(helpTimer);
  helpTimer = setTimeout(() => setHelpMenu(true, true), HELP_HOVER_MS);
});
btnHelp.addEventListener("pointerleave", () => { if (helpMenu.hidden) clearTimeout(helpTimer); });
const helpWrap = btnHelp.closest(".help-wrap");
helpWrap.addEventListener("pointerenter", () => { if (helpByHover) clearTimeout(helpTimer); });
helpWrap.addEventListener("pointerleave", () => {
  if (helpByHover) helpTimer = setTimeout(() => setHelpMenu(false), HELP_LEAVE_MS);
});
document.getElementById("btn-tour").addEventListener("click", () => {
  setHelpMenu(false);
  btnHelp.focus(); // where focus returns when the tour ends
  startTour();
});
helpMenu.addEventListener("click", (e) => {
  if (e.target.closest("a")) setHelpMenu(false); // the link opens in a new tab
});
helpMenu.addEventListener("keydown", (e) => {
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  const items = [...helpMenu.children];
  items[(items.indexOf(document.activeElement) + step + items.length) % items.length].focus();
});
document.addEventListener("click", (e) => {
  if (!helpMenu.hidden && !e.target.closest(".help-wrap")) setHelpMenu(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !helpMenu.hidden) {
    e.preventDefault();
    setHelpMenu(false);
    btnHelp.focus();
  }
});
