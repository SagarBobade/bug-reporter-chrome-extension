// settings.js — BugReporter settings page controller

const DEFAULT_SECTIONS = [
  { id: "summary",         label: "Summary",            default: true },
  { id: "environment",     label: "Environment",        default: true },
  { id: "steps",           label: "Steps to Reproduce", default: true },
  { id: "expected",        label: "Expected Behavior",  default: true },
  { id: "actual",          label: "Actual Behavior",    default: true },
  { id: "impact",          label: "Impact",             default: true },
  { id: "priority",        label: "Priority",           default: true },
  { id: "acceptance",      label: "Acceptance Criteria",default: true },
  { id: "logs",            label: "Logs / Errors",      default: false },
  { id: "screenshots",     label: "Screenshots",        default: false },
  { id: "workaround",      label: "Workaround",         default: false },
  { id: "context",         label: "Additional Context", default: true },
];

const AI_PROVIDERS = ["gemini", "openai", "anthropic", "xai"];
const DEFAULT_VOICE_LANGUAGE = "en-US";

const $ = id => document.getElementById(id);
let customSections = [];
let isDirty = false;
let testRun = 0; // goes up whenever a key test result would be out of date

// ── Load saved settings ───────────────────────────────────────────────────────
async function loadSettings() {
  return new Promise((resolve) => {
    chrome.storage.local.get("bugReporterSettings", (result) => {
      resolve(result.bugReporterSettings || {});
    });
  });
}

async function init() {
  const s = await loadSettings();

  // Voice language (speech recognition locale) — defaults to the previous hard-coded en-US
  $("voiceLanguage").value = s.voiceLanguage || DEFAULT_VOICE_LANGUAGE;

  // AI Provider
  const aiProvider = s.aiProvider || "gemini";
  $("aiProvider").value = aiProvider;
  showApiKeySection(aiProvider);

  // API Keys
  if (s.geminiApiKey) $("geminiApiKey").value = s.geminiApiKey;
  if (s.openaiApiKey) $("openaiApiKey").value = s.openaiApiKey;
  if (s.anthropicApiKey) $("anthropicApiKey").value = s.anthropicApiKey;
  if (s.xaiApiKey) $("xaiApiKey").value = s.xaiApiKey;

  // Model overrides — placeholder shows the built-in default for each provider
  AI_PROVIDERS.forEach(p => {
    const input = $(`${p}Model`);
    if (!input) return;
    input.placeholder = TicketUtils.DEFAULT_MODELS[p] || "";
    input.value = s.modelOverrides?.[p] || "";
  });

  // Legacy: migrate old apiKey to geminiApiKey
  if (s.apiKey && !s.geminiApiKey) {
    $("geminiApiKey").value = s.apiKey;
  }

  // Domain
  if (s.domainContext) $("domainContext").value = s.domainContext;
  if (s.techStack) $("techStack").value = s.techStack;

  // Summary - migrate old fields to new consolidated field if needed
  if (s.summaryFormat) $("summaryFormat").value = s.summaryFormat;
  if (s.summaryGuidelines) {
    $("summaryGuidelines").value = s.summaryGuidelines;
  } else if (s.summaryInclude || s.summaryExclude) {
    const migrated = [];
    if (s.summaryInclude) migrated.push("Include:\n" + s.summaryInclude);
    if (s.summaryExclude) migrated.push("Avoid:\n" + s.summaryExclude);
    $("summaryGuidelines").value = migrated.join("\n\n");
  }

  // Description rules
  if (s.descriptionGuidelines) {
    $("descriptionGuidelines").value = s.descriptionGuidelines;
  } else if (s.descInclude || s.descExclude) {
    const migrated = [];
    if (s.descInclude) migrated.push("Include:\n" + s.descInclude);
    if (s.descExclude) migrated.push("Avoid:\n" + s.descExclude);
    $("descriptionGuidelines").value = migrated.join("\n\n");
  }
  if (s.extraInstructions) $("extraInstructions").value = s.extraInstructions;

  // Custom sections
  customSections = s.customSections || [];
  renderCustomSections();

  // Section checkboxes
  const enabledSections = s.enabledSections || DEFAULT_SECTIONS.filter(sec => sec.default).map(sec => sec.id);
  renderSectionsGrid(enabledSections);

  // Output formatting (Markdown vs quotes for exact values) — defaults to on
  const useMarkdownFormatting = s.useMarkdownFormatting !== false;
  setHistoryToggle(s.historyEnabled !== false);
  $("historyRetentionDays").value = String(s.historyRetentionDays ?? 90);
  $("markdown-formatting-toggle").classList.toggle("checked", useMarkdownFormatting);
  $("markdown-formatting-toggle").querySelector(".check-box").textContent = useMarkdownFormatting ? "✓" : "";

  // Field checkboxes
  const enabledFields = s.enabledFields || ["component", "severity"];
  renderFieldGrid(enabledFields);

  // Video recording setting
  const videoRecordingEnabled = s.videoRecordingEnabled || false;
  renderVideoSettings(videoRecordingEnabled);

  // Webcam configuration
  const webcamEnabled = s.webcamEnabled || false;
  const webcamPosition = s.webcamPosition || "bottom-right";
  const webcamSize = s.webcamSize || 20;
  const recordingQuality = s.recordingQuality || 720;
  
  renderWebcamSettings(webcamEnabled);
  if (webcamPosition) $("webcamPosition").value = webcamPosition;
  if (webcamSize) $("webcamSize").value = webcamSize.toString();
  if (recordingQuality) $("recordingQuality").value = recordingQuality.toString();

  // Capture delay
  const captureDelay = s.captureDelay || 0;
  $("captureDelay").value = captureDelay.toString();

  renderThemes(BugReporterTheme.valid(s.theme));

  // Mark clean
  takeSnapshot();
  setDirty(false);

  // Listen for changes
  document.querySelectorAll("input, textarea, select").forEach(el => {
    el.addEventListener("input", () => setDirty(true));
    el.addEventListener("change", () => setDirty(true));
  });

  // AI Provider change handler
  $("aiProvider").addEventListener("change", (e) => {
    showApiKeySection(e.target.value);
    setDirty(true);
  });

  // Setup reveal buttons for all API keys
  document.querySelectorAll(".btn-reveal").forEach(btn => {
    const input = $(btn.dataset.target);
    const show = (visible) => {
      input.type = visible ? "text" : "password";
      btn.innerHTML = visible ? icons.eyeOff : icons.eye;
      btn.title = visible ? "Hide key" : "Show key";
      btn.setAttribute("aria-label", "Show API key"); // aria-pressed says whether it's on
      btn.setAttribute("aria-pressed", String(visible));
    };
    show(false);
    btn.addEventListener("click", () => show(input.type === "password"));
  });

  // A test result is about the key and model that were tested, not new ones.
  AI_PROVIDERS.forEach(p => {
    [$(`${p}ApiKey`), $(`${p}Model`)].forEach(el => el.addEventListener("input", () => clearKeyMessage(p)));
  });

  // Setup test buttons for all API keys
  document.querySelectorAll(".btn-test").forEach(btn => {
    btn.addEventListener("click", () => testApiKey(btn.dataset.provider));
  });
}

// ── Show/Hide API Key Sections ────────────────────────────────────────────────
function showApiKeySection(provider) {
  AI_PROVIDERS.forEach(p => {
    const section = $(`${p}-key-section`);
    if (section) {
      section.style.display = p === provider ? "block" : "none";
    }
  });
  updateKeyPrivacyHost(provider);
}

// Names the exact server the key goes to, worked out from the code that sends
// the requests (TicketUtils.providerHost), so this note can't drift from reality.
function updateKeyPrivacyHost(provider) {
  const el = $("key-privacy-host");
  if (el) el.textContent = TicketUtils.providerHost(provider) || "the provider you choose";
}

// A key that just worked is what people came to set up, so it's saved right away
// (with its provider and model). Other edits on the page still wait for Save.
async function saveTestedKey(provider) {
  const { bugReporterSettings: stored = {} } = await chrome.storage.local.get("bugReporterSettings");
  const form = collectSettings();
  const keyField = `${provider}ApiKey`;
  const modelOverrides = { ...stored.modelOverrides };
  if (form.modelOverrides[provider]) modelOverrides[provider] = form.modelOverrides[provider];
  else delete modelOverrides[provider];
  const saved = { aiProvider: provider, [keyField]: form[keyField], modelOverrides };
  await chrome.storage.local.set({ bugReporterSettings: { ...stored, ...saved } });

  const snapshot = { ...JSON.parse(savedSnapshot), ...saved };
  savedSnapshot = JSON.stringify(Object.fromEntries(Object.keys(form).map((k) => [k, snapshot[k]])));
  setDirty(true); // recompares: clean unless something else changed
}

// ── Message under the key field ───────────────────────────────────────────────
function showKeyMessage(provider, text, type) {
  const result = document.querySelector(`.api-test-result[data-provider="${provider}"]`);
  result.textContent = text;
  result.className = `api-test-result visible ${type}`;
}

function clearKeyMessage(provider) {
  testRun++; // a test still running is about the old key
  const result = document.querySelector(`.api-test-result[data-provider="${provider}"]`);
  result.textContent = "";
  result.className = "api-test-result";
  $(`${provider}ApiKey`).removeAttribute("aria-invalid");
}

// Saving without a key is allowed, but then no ticket can be made: say so.
function warnMissingKey(provider) {
  const name = TicketUtils.providerLabel(provider);
  const input = $(`${provider}ApiKey`);
  input.setAttribute("aria-invalid", "true");
  showKeyMessage(provider, `Add a key here. BugReporter can't make tickets with ${name} without one.`, "error");
  showToast(`Saved, but there's no API key for ${name} yet`, "warning", 6000);
  input.scrollIntoView({ block: "center" });
  input.focus({ preventScroll: true });
}

// ── Test API Key ──────────────────────────────────────────────────────────────
async function testApiKey(provider) {
  const keyInput = $(`${provider}ApiKey`);
  const apiKey = keyInput?.value.trim();
  const btn = document.querySelector(`.btn-test[data-provider="${provider}"]`);

  if (!apiKey) {
    showKeyMessage(provider, "Enter an API key first", "error");
    return;
  }
  clearKeyMessage(provider);
  const run = testRun;

  // Show testing state
  btn.disabled = true;
  btn.textContent = "Testing...";
  btn.classList.add("testing");

  try {
    const res = await chrome.runtime.sendMessage({
      type: "TEST_API_KEY",
      provider: provider,
      key: apiKey,
      model: $(`${provider}Model`)?.value.trim() || ""
    });
    if (run !== testRun) return; // the key was changed meanwhile
    if (res?.ok) {
      await saveTestedKey(provider);
      showKeyMessage(provider, `✓ Works, and saved. Tickets now use ${TicketUtils.providerLabel(provider)} (${res.model}).`, "success");
    } else {
      showKeyMessage(provider, "✗ " + (res?.error || "Connection failed"), "error");
    }
  } catch (err) {
    if (run === testRun) showKeyMessage(provider, "✗ " + err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "Test";
    btn.classList.remove("testing");
  }
}

// ── Theme ─────────────────────────────────────────────────────────────────────
function renderThemes(current) {
  $("theme-grid").replaceChildren(...BugReporterTheme.THEMES.map((t) => {
    const card = document.createElement("label");
    card.className = "theme-card";
    card.dataset.theme = t.id; // themes.css colours the card from this
    card.innerHTML = `<span class="theme-sample" aria-hidden="true"><b>Aa</b><i></i><u></u></span>
      <span class="theme-name">${t.name}</span><span class="theme-hint">${t.hint}</span>`;
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "theme";
    radio.value = t.id;
    radio.checked = t.id === current;
    radio.addEventListener("change", () => { BugReporterTheme.show(t.id); setDirty(true); });
    card.prepend(radio);
    return card;
  }));
}

function getTheme() {
  return BugReporterTheme.valid(document.querySelector('input[name="theme"]:checked')?.value);
}

// ── Sections grid ─────────────────────────────────────────────────────────────
function renderSectionsGrid(enabledSections) {
  const grid = $("sections-grid");
  grid.innerHTML = "";

  DEFAULT_SECTIONS.forEach(sec => {
    const checked = enabledSections.includes(sec.id);
    const div = document.createElement("div");
    div.className = "section-check" + (checked ? " checked" : "");
    div.dataset.id = sec.id;
    div.innerHTML = `
      <div class="check-box">${checked ? "✓" : ""}</div>
      <span class="check-label">${sec.label}</span>
    `;
    div.addEventListener("click", () => {
      div.classList.toggle("checked");
      const box = div.querySelector(".check-box");
      box.textContent = div.classList.contains("checked") ? "✓" : "";
      setDirty(true);
    });
    grid.appendChild(div);
  });
}

function getEnabledSections() {
  return Array.from(document.querySelectorAll(".section-check.checked"))
    .map(el => el.dataset.id)
    .filter(Boolean);
}

// ── Output formatting toggle ─────────────────────────────────────────────────
$("markdown-formatting-toggle").addEventListener("click", () => {
  const el = $("markdown-formatting-toggle");
  el.classList.toggle("checked");
  el.querySelector(".check-box").textContent = el.classList.contains("checked") ? "✓" : "";
  setDirty(true);
});

// ── History toggle ────────────────────────────────────────────────────────────
function setHistoryToggle(on) {
  const el = $("history-toggle");
  el.classList.toggle("checked", on);
  el.querySelector(".check-box").textContent = on ? "✓" : "";
  $("historyRetentionDays").disabled = !on;
}
function isHistoryEnabled() {
  return $("history-toggle").classList.contains("checked");
}
function getHistoryRetentionDays() {
  const v = parseInt($("historyRetentionDays").value, 10);
  return Number.isFinite(v) && v >= 0 ? v : 90;
}
$("history-toggle").addEventListener("click", () => { setHistoryToggle(!isHistoryEnabled()); setDirty(true); });

// Every tick box on this page is a styled div: make them all work as checkboxes
// for the keyboard and screen readers, including ones rendered later.
const TOGGLES = ".section-check, .format-toggle";
function syncToggle(el) {
  el.setAttribute("role", "checkbox");
  el.tabIndex = 0;
  el.setAttribute("aria-checked", String(el.classList.contains("checked")));
  el.querySelector(".check-box")?.setAttribute("aria-hidden", "true");
}
document.querySelectorAll(TOGGLES).forEach(syncToggle);
new MutationObserver((changes) => {
  for (const c of changes) {
    if (c.type === "attributes") { if (c.target.matches(TOGGLES)) syncToggle(c.target); }
    else c.addedNodes.forEach((n) => { if (n.nodeType === 1 && n.matches(TOGGLES)) syncToggle(n); });
  }
}).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
document.addEventListener("keydown", (e) => {
  if ((e.key === " " || e.key === "Enter") && e.target.matches?.(TOGGLES)) { e.preventDefault(); e.target.click(); }
});

function getUseMarkdownFormatting() {
  return $("markdown-formatting-toggle").classList.contains("checked");
}

// ── Field configuration ───────────────────────────────────────────────────────
function renderFieldGrid(enabledFields) {
  // Video Recording has its own handler: it also shows or hides the video options
  const fieldChecks = document.querySelectorAll('.section-check[data-field]:not([data-field="videoRecording"])');

  fieldChecks.forEach(div => {
    const fieldId = div.dataset.field;
    const checked = enabledFields.includes(fieldId);

    div.className = "section-check" + (checked ? " checked" : "");
    const box = div.querySelector(".check-box");
    box.textContent = checked ? "✓" : "";

    if (!div._hasHandler) {
      div.addEventListener("click", () => {
        div.classList.toggle("checked");
        const box = div.querySelector(".check-box");
        box.textContent = div.classList.contains("checked") ? "✓" : "";
        setDirty(true);
      });
      div._hasHandler = true;
    }
  });
}

function getEnabledFields() {
  return Array.from(document.querySelectorAll('.section-check.checked[data-field]'))
    .map(el => el.dataset.field)
    .filter(f => f !== "videoRecording");
}

// ── Webcam Configuration ─────────────────────────────────────────────────────
function renderWebcamSettings(enabled) {
  const webcamCheck = $("webcam-enabled-check");
  const webcamConfig = $("webcam-config");
  
  if (!webcamCheck) return;

  webcamCheck.className = "section-check" + (enabled ? " checked" : "");
  const box = webcamCheck.querySelector(".check-box");
  box.textContent = enabled ? "✓" : "";
  
  // Show/hide config section
  if (webcamConfig) {
    webcamConfig.style.display = enabled ? "block" : "none";
  }

  if (!webcamCheck._hasHandler) {
    webcamCheck.addEventListener("click", () => {
      webcamCheck.classList.toggle("checked");
      const box = webcamCheck.querySelector(".check-box");
      const isChecked = webcamCheck.classList.contains("checked");
      box.textContent = isChecked ? "✓" : "";
      
      // Toggle webcam config visibility
      if (webcamConfig) {
        webcamConfig.style.display = isChecked ? "block" : "none";
      }
      
      setDirty(true);
    });
    webcamCheck._hasHandler = true;
  }
}

function isWebcamEnabled() {
  const webcamCheck = $("webcam-enabled-check");
  return webcamCheck ? webcamCheck.classList.contains("checked") : false;
}

// ── Video Recording Settings ─────────────────────────────────────────────────
function renderVideoSettings(enabled) {
  const videoCheck = document.querySelector('.section-check[data-field="videoRecording"]');
  if (!videoCheck) return;

  videoCheck.className = "section-check" + (enabled ? " checked" : "");
  const box = videoCheck.querySelector(".check-box");
  box.textContent = enabled ? "✓" : "";
  const showConfig = () => {
    $("video-config-section").hidden = $("nav-video").hidden = !isVideoRecordingEnabled();
  };
  showConfig();

  if (!videoCheck._hasHandler) {
    videoCheck.addEventListener("click", () => {
      videoCheck.classList.toggle("checked");
      const box = videoCheck.querySelector(".check-box");
      box.textContent = videoCheck.classList.contains("checked") ? "✓" : "";
      showConfig();
      setDirty(true);
    });
    videoCheck._hasHandler = true;
  }
}

function isVideoRecordingEnabled() {
  const videoCheck = document.querySelector('.section-check[data-field="videoRecording"]');
  return videoCheck ? videoCheck.classList.contains("checked") : false;
}

// ── Custom sections ───────────────────────────────────────────────────────────
function renderCustomSections() {
  const wrap = $("custom-sections-wrap");
  wrap.querySelectorAll(".tag").forEach(t => t.remove());
  customSections.forEach((name, i) => {
    const tag = document.createElement("div");
    tag.className = "tag";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove ${name}`);
    tag.append(`${name} `, remove);
    remove.addEventListener("click", () => {
      customSections.splice(i, 1);
      renderCustomSections();
      setDirty(true);
    });
    wrap.insertBefore(tag, $("custom-section-input"));
  });
}

// Turns whatever is typed in the box into a section.
function addCustomSection() {
  const input = $("custom-section-input");
  const val = input.value.replace(/,/g, " ").trim();
  input.value = "";
  if (!val || customSections.includes(val)) return;
  customSections.push(val);
  renderCustomSections();
  setDirty(true);
}
$("custom-section-input").addEventListener("blur", addCustomSection);

$("custom-section-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === ",") {
    e.preventDefault();
    addCustomSection();
  }
  if (e.key === "Backspace" && !e.target.value && customSections.length) {
    customSections.pop();
    renderCustomSections();
    setDirty(true);
  }
});

// Only non-empty overrides are stored; an empty field means "use the default".
function getModelOverrides() {
  const out = {};
  AI_PROVIDERS.forEach(p => {
    const v = $(`${p}Model`)?.value.trim();
    if (v) out[p] = v;
  });
  return out;
}

// ── Save ──────────────────────────────────────────────────────────────────────
// Everything on the form, as it is stored.
function collectSettings() {
  return {
    aiProvider:           $("aiProvider").value,
    theme:                getTheme(),
    voiceLanguage:        $("voiceLanguage").value,
    geminiApiKey:         $("geminiApiKey").value.trim(),
    openaiApiKey:         $("openaiApiKey").value.trim(),
    anthropicApiKey:      $("anthropicApiKey").value.trim(),
    xaiApiKey:            $("xaiApiKey").value.trim(),
    modelOverrides:       getModelOverrides(),
    domainContext:        $("domainContext").value.trim(),
    techStack:            $("techStack").value.trim(),
    summaryFormat:        $("summaryFormat").value.trim(),
    summaryGuidelines:    $("summaryGuidelines").value.trim(),
    descriptionGuidelines: $("descriptionGuidelines").value.trim(),
    extraInstructions:    $("extraInstructions").value.trim(),
    enabledSections:      getEnabledSections(),
    enabledFields:        getEnabledFields(),
    customSections,
    useMarkdownFormatting: getUseMarkdownFormatting(),
    videoRecordingEnabled: isVideoRecordingEnabled(),
    webcamEnabled:        isWebcamEnabled(),
    webcamPosition:       $("webcamPosition") ? $("webcamPosition").value : "bottom-right",
    webcamSize:           $("webcamSize") ? parseInt($("webcamSize").value) : 20,
    recordingQuality:     $("recordingQuality") ? parseInt($("recordingQuality").value) : 720,
    captureDelay:         $("captureDelay") ? parseInt($("captureDelay").value) : 0,
    historyEnabled:       isHistoryEnabled(),
    historyRetentionDays: getHistoryRetentionDays(),
  };
}

// The form as last saved; "unsaved" means it differs from this.
let savedSnapshot = "";
const takeSnapshot = () => { savedSnapshot = JSON.stringify(collectSettings()); };

window.addEventListener("beforeunload", (e) => {
  if (isDirty) e.preventDefault(); // Chrome asks "Leave site?"
});

$("btn-save").addEventListener("click", async () => {
  addCustomSection(); // a name typed but not confirmed with Enter

  const settings = collectSettings();
  if (!settings.enabledSections.length && !settings.customSections.length) {
    showToast("Choose at least one ticket section before saving", "error");
    $("sections-grid").scrollIntoView({ block: "center" });
    $("sections-grid").querySelector(".section-check")?.focus({ preventScroll: true });
    return;
  }

  // Save settings
  await new Promise(resolve => {
    chrome.storage.local.set({ bugReporterSettings: settings }, resolve);
  });
  takeSnapshot();

  setDirty(false);
  const status = $("save-status");
  if (!settings[`${settings.aiProvider}ApiKey`]) {
    status.textContent = "Saved, but the API key is missing";
    status.classList.replace("saved", "warn");
    warnMissingKey(settings.aiProvider);
    return;
  }
  status.textContent = "✓ Saved!";
  status.classList.add("saved");
  setTimeout(() => {
    if (!isDirty) status.textContent = "All changes saved";
  }, 2000);
});

// ── Dirty state ───────────────────────────────────────────────────────────────
function setDirty(dirty) {
  isDirty = dirty && JSON.stringify(collectSettings()) !== savedSnapshot;
  dirty = isDirty;
  const status = $("save-status");
  status.classList.remove("warn");
  if (dirty) {
    status.textContent = "Unsaved changes";
    status.classList.remove("saved");
  } else {
    status.textContent = "All changes saved";
    status.classList.add("saved");
  }
}

// ── Export Settings ──────────────────────────────────────────────────────────
$("btn-export").addEventListener("click", () => {
  const settings = {
    aiProvider:           $("aiProvider").value,
    theme:                getTheme(),
    voiceLanguage:        $("voiceLanguage").value,
    modelOverrides:       getModelOverrides(),
    domainContext:        $("domainContext").value.trim(),
    techStack:            $("techStack").value.trim(),
    summaryFormat:        $("summaryFormat").value.trim(),
    summaryGuidelines:    $("summaryGuidelines").value.trim(),
    descriptionGuidelines: $("descriptionGuidelines").value.trim(),
    extraInstructions:    $("extraInstructions").value.trim(),
    enabledSections:      getEnabledSections(),
    enabledFields:        getEnabledFields(),
    customSections,
    useMarkdownFormatting: getUseMarkdownFormatting(),
    videoRecordingEnabled: isVideoRecordingEnabled(),
    webcamEnabled:        isWebcamEnabled(),
    webcamPosition:       $("webcamPosition") ? $("webcamPosition").value : "bottom-right",
    webcamSize:           $("webcamSize") ? parseInt($("webcamSize").value) : 20,
    recordingQuality:     $("recordingQuality") ? parseInt($("recordingQuality").value) : 720,
    captureDelay:         $("captureDelay") ? parseInt($("captureDelay").value) : 0,
    historyEnabled:       isHistoryEnabled(),
    historyRetentionDays: getHistoryRetentionDays(),
    exportedAt: new Date().toISOString(),
    version: "1.2"
  };

  // Note: API keys are NOT exported for security reasons

  const blob = new Blob([JSON.stringify(settings, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `bugreporter-settings-${Date.now()}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  showToast("Settings exported successfully!", "success");
});

// ── Import Settings ──────────────────────────────────────────────────────────
$("btn-import").addEventListener("click", () => {
  $("import-file").click();
});

$("import-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  try {
    const text = await file.text();
    const settings = JSON.parse(text);

    if (!settings.version) {
      throw new Error("Invalid settings file format");
    }

    // Apply imported settings to form
    // Only accept a language this page offers, so a bad file can't leave the select blank
    if (settings.voiceLanguage && [...$("voiceLanguage").options].some(o => o.value === settings.voiceLanguage)) {
      $("voiceLanguage").value = settings.voiceLanguage;
    }
    if (settings.aiProvider) {
      $("aiProvider").value = settings.aiProvider;
      showApiKeySection(settings.aiProvider);
    }
    if (typeof settings.theme === "string") {
      const theme = BugReporterTheme.valid(settings.theme);
      renderThemes(theme);
      BugReporterTheme.show(theme);
    }
    if (settings.domainContext) $("domainContext").value = settings.domainContext;
    if (settings.techStack) $("techStack").value = settings.techStack;
    if (settings.summaryFormat) $("summaryFormat").value = settings.summaryFormat;
    if (settings.summaryGuidelines) $("summaryGuidelines").value = settings.summaryGuidelines;
    if (settings.descriptionGuidelines) $("descriptionGuidelines").value = settings.descriptionGuidelines;
    if (settings.extraInstructions) $("extraInstructions").value = settings.extraInstructions;

    if (settings.enabledSections) {
      renderSectionsGrid(settings.enabledSections);
    }

    if (settings.enabledFields) {
      renderFieldGrid(settings.enabledFields);
    }

    if (settings.customSections) {
      customSections = settings.customSections;
      renderCustomSections();
    }

    if (typeof settings.useMarkdownFormatting === "boolean") {
      $("markdown-formatting-toggle").classList.toggle("checked", settings.useMarkdownFormatting);
      $("markdown-formatting-toggle").querySelector(".check-box").textContent = settings.useMarkdownFormatting ? "✓" : "";
    }

    if (typeof settings.videoRecordingEnabled === "boolean") {
      renderVideoSettings(settings.videoRecordingEnabled);
    }

    // Import webcam settings
    if (typeof settings.webcamEnabled === "boolean") {
      renderWebcamSettings(settings.webcamEnabled);
    }
    if (settings.webcamPosition && $("webcamPosition")) {
      $("webcamPosition").value = settings.webcamPosition;
    }
    if (settings.webcamSize && $("webcamSize")) {
      $("webcamSize").value = settings.webcamSize.toString();
    }
    if (settings.recordingQuality && $("recordingQuality")) {
      $("recordingQuality").value = settings.recordingQuality.toString();
    }
    // Only accept a delay this page offers, so a bad file can't leave the select blank
    if (settings.captureDelay !== undefined && $("captureDelay") &&
        [...$("captureDelay").options].some(o => o.value === String(settings.captureDelay))) {
      $("captureDelay").value = String(settings.captureDelay);
    }
    if (typeof settings.historyEnabled === "boolean") setHistoryToggle(settings.historyEnabled);
    if ([...$("historyRetentionDays").options].some(o => o.value === String(settings.historyRetentionDays))) {
      $("historyRetentionDays").value = String(settings.historyRetentionDays);
    }
    if (settings.modelOverrides && typeof settings.modelOverrides === "object") {
      AI_PROVIDERS.forEach(p => {
        const input = $(`${p}Model`);
        const v = settings.modelOverrides[p];
        if (input) input.value = typeof v === "string" ? v : "";
      });
    }

    setDirty(true);
    showToast("Settings imported! Click Save to apply.", "success");

  } catch (err) {
    showToast("Failed to import: " + err.message, "error");
  }

  e.target.value = "";
});

function showStatus(message, type = "info") {
  const status = $("save-status");
  status.textContent = message;
  if (type === "success") {
    status.style.color = "var(--success)";
  } else if (type === "error") {
    status.style.color = "var(--danger)";
  }
  setTimeout(() => {
    status.style.color = "";
    if (!isDirty) {
      status.textContent = "All changes saved";
    } else {
      status.textContent = "Unsaved changes";
    }
  }, 3000);
}

// The header and section links stay on screen; sections stop below them.
new ResizeObserver(() => {
  const root = document.documentElement.style;
  root.setProperty("--header-h", `${document.querySelector(".header").offsetHeight}px`);
  root.setProperty("--nav-h", `${document.querySelector(".section-nav").offsetHeight}px`);
}).observe(document.body);

init();
