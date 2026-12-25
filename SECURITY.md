# Security policy

## Reporting a problem

Please report security problems privately, not in a public issue:
use **Report a vulnerability** on this repository's **Security** tab
(GitHub private vulnerability reporting).

Include what you found, how to reproduce it, and which version you used
(shown on `chrome://extensions`). You'll get a reply as soon as possible.

Only the latest version in the Chrome Web Store gets fixes.

## What counts

For example:
- a way for a website to read or use the API key, history, screenshots or recordings
- a way for a website to make the extension call an AI provider
- ticket, note or transcript text that ends up running as code or changing the page
- data sent anywhere other than the AI provider the user chose

## How the extension protects users

- API keys stay in this browser's local extension storage. They are sent only to
  the chosen AI provider, and are never included in exported settings.
- There is no BugReporter server. Screenshots, recordings and history stay in the browser.
- No remote code: every script ships in the package, and the pages' Content Security
  Policy only allows the extension's own scripts.
- Websites can't send the extension messages. Its content scripts may only report the
  microphone state and transcript; everything else must come from the extension's own pages.
- Text from the AI, notes and transcripts is shown as text or escaped HTML.
- The only third-party code is listed, with checksums, in `lib/VENDORED.md`.
