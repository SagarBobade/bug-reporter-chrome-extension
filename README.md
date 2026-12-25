# 🐛 BugReporter — Ticket Generator

A Chrome extension (Manifest V3) that turns screenshots, notes, voice and screen recordings into copy-paste-ready bug tickets using an AI model. You bring your own API key, and you can choose **Gemini, OpenAI, Anthropic (Claude) or xAI (Grok)**.

---

## ✨ Features

- **Capture:** screenshot the visible tab, capture and annotate, or upload images (up to 6 per ticket).
- **Annotate:** freehand draw, arrows (Shift snaps to 45°), rectangles, rounded rectangles, circles (stretch them into ovals), blur/redact (pixelate private data before it reaches the AI or the ticket), highlighter, text and crop, in four line/text sizes, with undo/redo. Shapes can be selected, moved and resized. Closing with unsaved drawing asks first.
- **Voice notes:** dictate the bug description with the mic button, or your feedback in Refine with AI with the mic beside the chat box. It uses Chrome's built-in speech recognition, so it's free and needs no setup.
- **Video recording** (optional): record a screen, window or tab with mic audio. Options include a webcam picture-in-picture, an automatic voice transcript added to your description, and trimming before you save.
- **GIF recording:** record up to 12 seconds of the current tab as an animated GIF.
- **AI ticket generation:** produces a structured ticket (Summary, Steps to Reproduce, Expected/Actual, Impact and more). It runs in the background, so you can close the popup, and you can cancel it.
- **Batch reports:** paste, type or **dictate** a rough list of issues (say "next bug" between them), let the AI split it into separate bugs (it flags likely duplicates), review (set component and severity, attach screenshots, merge or remove with undo), then generate a ticket for each. Edit any ticket by hand or refine it with AI (typed or dictated feedback), go back to its previous version, copy them one by one, copy all, or export a CSV for Jira's importer.
- **Insights & history:** the 📊 icon in the popup opens a page with the tickets you've generated (searchable, with thumbnails), how many were copied, tickets per day, top sites, severity and component breakdowns. Stored only in your browser; you can clear it or turn it off in Settings.
- **Refine with AI:** chat with the AI to tweak the ticket ("make it shorter", "add a step for login").
- **Rich copy:** copies the ticket as formatted HTML plus the screenshots (several screenshots are combined into one image), ready to paste into Jira, Linear and similar tools.
- **Quick tour:** a short walkthrough opens the first time you use the popup, and again next time if you close the popup before finishing it. Replay it anytime from the **?** icon.
- **Keyboard shortcuts:** capture screenshots and toggle voice notes without opening the popup.
- **Configurable output:** choose which sections appear, add custom sections, product context, tech stack and summary/description writing rules. Settings can be exported and imported as JSON.
- **Themes:** Midnight (the default), Paper, Blueprint, Terminal, Poster and Ember. Pick one under Settings → Appearance; it applies to the popup and BugReporter's own pages.
- **Token usage:** shows the tokens used per ticket and the running total.

> Video and GIF recordings are **not sent to the AI**. They are for download, so you can attach them to your ticket. Only screenshots and text are sent.

---

## 🚀 Installation

1. Clone or download this folder.
2. Open `chrome://extensions/` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select this folder.
4. Pin the extension to your toolbar.

There's no build step. The extension is plain JavaScript.

## 🔑 Setup: add an API key

1. Click the extension icon, then **⚙️** (or the "⬤ add key" badge) to open Settings.
2. Choose an **AI provider** and paste your key:

   | Provider | Default model | Get a key |
   |---|---|---|
   | Gemini (default) | `gemini-2.5-flash` | [Google AI Studio](https://aistudio.google.com/apikey) |
   | OpenAI | `gpt-5.5` | [OpenAI Platform](https://platform.openai.com/api-keys) |
   | Anthropic | `claude-opus-5-5` | [Anthropic Console](https://console.anthropic.com/settings/keys) |
   | xAI | `grok-2-vision-1212` | [xAI Console](https://console.x.ai/) |

   Optionally type a different model ID in the **Model** field under the key (e.g. a cheaper or newer model). Leave it empty to use the default. The model must accept image input.

3. Click **Test**, then **Save Settings**. Test uses the same model as generation, so a pass means both the key and the model ID work. The popup badge changes to "⬤ connected".

On first install, default settings are loaded from `setting-data.json`. API keys always start empty. When an update changes the default ticket title or description rules, settings you never edited move to the new defaults; anything you changed is kept.

> 🔒 Your key stays on this device. See [Privacy](#-privacy) below.

---

## 🔒 Privacy

BugReporter has no server. Nothing you capture or type passes through us.

- **Your API key** is stored only in this browser on this computer (`chrome.storage.local`). It isn't synced to your Google account and isn't included when you export settings. It's sent directly from your browser to the AI provider you chose (for example `api.anthropic.com`), only when you generate a ticket or test the key, and to no one else. It's saved unencrypted in your browser profile, like other extension settings, so avoid using it on a shared computer profile. Removing the extension deletes it, and you can revoke it anytime in your provider's console.
- **Screenshots and descriptions** go only to that same AI provider, when you generate or refine. Video and GIF recordings are never sent anywhere; they're for you to download.
- **Ticket history and counters** (Insights) stay in your browser. You can clear the history or turn it off in Settings.
- **Your voice:** Dictation uses Chrome's built-in speech recognition, which sends your audio to Google's speech service to turn it into text. BugReporter never receives or stores the audio, only the resulting text. For screen recordings, the live transcript works the same way, while the recording itself (including your microphone audio) is saved only on your computer and never uploaded.
- **Scripts that run on web pages** (voice dictation, recording controls) never read extension storage, so your keys are never loaded into a website's process.

These promises are checked by automated tests (`test/privacy.test.js`), which fail if the code ever starts sending data anywhere new. The code is open: you can read it in this repository.

## 🎯 How to use

1. Go to the page with the bug.
2. Open the extension and add evidence:
   - **Capture current screen**, **Capture & Annotate** or **Upload**
   - optionally **Record GIF** or **Record Video** (turn on video in Settings → Popup UI Fields)
3. Describe the bug. Type it, or click 🎙️ to dictate.
4. Optionally set **Component** and **Severity**.
5. Click **✨ Generate Ticket**. You need at least one screenshot or a description.
6. Review the ticket. You can:
   - refine it in **Refine with AI**,
   - open **edit inputs** to change the note/component/severity and click **Regenerate**,
   - click **↺ redo** to regenerate with the same inputs.
7. Click **⎘ Copy** and paste into your tracker. Download the video or GIF separately and attach it.
8. Click **← Start new bug report** to clear everything.

Your work is saved automatically. Closing and reopening the popup keeps your screenshots, notes, the generated ticket and the chat.

### ⌨️ Keyboard shortcuts

| Shortcut (Windows/Linux · macOS) | Action |
|---|---|
| `Ctrl+Shift+S` · `⌘+Shift+S` | Capture the visible tab into the current report |
| `Ctrl+Shift+M` · `⌘+Shift+M` | Start or stop the voice note |

- The shortcuts work while the popup is closed. The toolbar badge shows what happened: the screenshot count (e.g. `3`), `MAX` when 6 screenshots are already attached, `REC` while the mic is on, and `!` on error (for example on `chrome://` pages).
- Shortcut screenshots are taken instantly. The "Delay Before Capture" setting applies only to the popup buttons.
- Chrome may skip a suggested shortcut that clashes with another extension. To check or change them, go to `chrome://extensions/shortcuts`.

---

## ⚙️ Settings

| Section | What it controls |
|---|---|
| Voice Input | **Voice Language**: the language and accent you dictate in. Matching your accent (e.g. English (India)) noticeably improves voice-to-text accuracy. Applies to voice notes and video transcripts |
| Appearance | Theme for the popup and BugReporter's own pages. The recording controls shown on websites keep their own look |
| AI Provider | Provider, per-provider API keys (a key that passes **Test** is saved right away) and an optional model override |
| About your product | What it does and what it's built with, added to the prompt |
| Ticket Sections | Summary, Environment, Steps, Expected, Actual, Impact, Priority, Acceptance Criteria, Logs, Screenshots, Workaround, Additional Context, plus your own custom sections |
| Output Formatting | Show exact values as `code` and **bold** instead of in quotes |
| Ticket title / Ticket description | Title format and writing rules for the AI |
| Popup options | Show/hide Component, Severity and Video Recording |
| Screenshot delay | Delay before capture (0–5 s), useful for opening menus or hover states |
| Video recording (when turned on) | Quality, webcam on/off, webcam position and size |

**Export** and **Import** (in the footer) share a team configuration as JSON. After importing, click **Save** to apply it.

---

## 📁 Project structure

```
manifest.json              MV3 config: permissions, shortcuts, content script
background.js              Service worker: prompt building, AI calls, background generation,
                           screenshots, keyboard shortcuts, GIF orchestration
popup.html / popup.js      Main popup UI
content.js                 Runs on pages: speech recognition for voice notes
annotate.html / .js        Screenshot annotation editor (opens in a tab)
recorder.html / .js        Video recorder and trimmer (opens in a tab)
recording-controls.js      Floating REC controls injected into the recorded page
gif-recording-controls.js  Floating GIF controls injected into the recorded page
offscreen.html / .js       Offscreen document that captures and encodes GIFs
settings.html / .js        Settings page
batch.html / batch.js      Batch page: split a list into issues, review, generate many tickets
history.html / history.js  Insights & history page (local ticket log, charts, CSV export)
setting-data.json          Default settings applied on first install
styles.css, toast.js, icons.js   Shared styles, toasts, SVG icons
themes.css, theme.js       Colours and fonts of each theme, and the script that applies the chosen one
lib/ticket-utils.js        Pure helpers shared by the service worker, popup and tests:
                           models, provider request/response handling, environment
                           parsing, Markdown→HTML
lib/dom-utils.js           Browser helpers shared by the popup, batch and history pages
                           (PNG conversion, thumbnails, rich clipboard, page environment, CSV download)
lib/gif.js, gif.worker.js  Vendored gif.js encoder (version and checksums in lib/VENDORED.md)
test/                      Unit tests (Node's built-in test runner)
scripts/build-zip.mjs      Release build for the Chrome Web Store (npm run build)
icons/                     Extension icons
knowledge.md               Detailed internals: data flow, storage keys, messages, known issues
```

See **[knowledge.md](knowledge.md)** for architecture, storage keys, message types and implementation notes.

---

## 🔧 Development

- After changing `background.js` or `manifest.json`, click **Reload** on `chrome://extensions`.
- After changing `content.js`, reload the extension **and** refresh any open tabs. (The mic shortcut injects the script into tabs that don't have it yet.)
- To debug:
  - popup: right-click the popup and choose **Inspect**
  - service worker: the "service worker" link on `chrome://extensions`
  - GIF offscreen document: `chrome://inspect/#other`
- To change default models, edit `DEFAULT_MODELS` in `lib/ticket-utils.js`. Request bodies are built by `buildProviderRequest` in the same file. The prompt is `buildPrompt` in `background.js`.

### Release build

```
npm run build
```

Builds `dist/bug-reporter-<version>.zip` for the Chrome Web Store from committed files only. It refuses to run with uncommitted changes, leaves out tests and docs, checks that every file the extension loads is included, scans for API keys, runs the tests, and writes a `.sha256` checksum next to the zip.

### Tests

```
npm test
```

Needs Node 20 or newer, with no dependencies to install. The tests cover the shared helpers in `lib/ticket-utils.js` and the service worker: `background.js` is loaded into a sandbox with a fake `chrome` API and a mocked `fetch`, so no API key or network is used. UI pages (popup, settings, annotator) are not unit-tested; check them by loading the unpacked extension.

## 🛡️ Security

Found a security problem? Please report it privately, as described in [SECURITY.md](SECURITY.md).

---

## 💬 Feedback and support

- [Report an issue or request a feature](https://www.linkedin.com/in/sagar-bobade/)
- [Rate Bug Reporter](https://chromewebstore.google.com/detail/ifiehfimgfiemenlcfgopapgjpdcpghm?utm_source=item-share-cb)
- [Buy me a coffee](https://buymeacoffee.com/sagarbobade)

These links are also in the popup's **?** menu and at the bottom of Settings.

---

## ⚠️ Limitations

| Limitation | Detail |
|---|---|
| Screenshots per ticket | 6 max, to keep the AI request size reasonable |
| GIF length | 12 s max, 12 fps, up to 1280 px wide |
| Restricted pages | Capture, recording and voice don't work on `chrome://` or extension pages |
| Voice accuracy | Uses Chrome's built-in speech recognition, so pick your accent under Settings → Voice Language |
| API rate limits | Depend on your provider plan |

---

## 📄 License

[MIT](LICENSE) © 2026 Sagar Bobade
