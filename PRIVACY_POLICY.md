# CleanTrace Privacy Policy

_Last updated: 3 December 2026 · Applies to CleanTrace v1.0.5 and later_

CleanTrace is a Chrome extension that helps you find and remove **your own** Instagram activity (comments, shared posts in DMs, likes, reposts) related to a username you choose. It is built to work entirely on your computer.

## Summary

- CleanTrace does **not** collect, sell, share or transmit any personal data.
- CleanTrace has **no servers, no accounts, no analytics and no tracking**.
- CleanTrace **never** reads, stores or sends your Instagram password, session cookies or security tokens.
- Everything the extension stores stays in your browser and can be deleted with one click.

## What the extension processes, and where

| Data | Why | Where it lives |
| --- | --- | --- |
| The Instagram data export (ZIP/JSON) you choose to import | To find items related to your target username | Parsed in memory inside the extension; only matching items are kept |
| Matching items (type, link, date, short text preview, target username) | To build the cleanup queue and show progress | IndexedDB of the extension, on your device |
| Cleanup results and audit log (what was removed, skipped or failed) | To let you review and export a report | IndexedDB of the extension, on your device |
| Settings (language, speed preset, limits) and rate-limiter counters | To respect your preferences and keep a safe pace | `chrome.storage.local`, on your device |
| Selector configuration (how buttons on Instagram are recognised) | To find the right buttons on the page | Bundled with the extension; cached in `chrome.storage.local` |

The archive file itself is never uploaded anywhere and is released from memory after import. Reports you export (CSV/HTML) are saved only where you choose to save them.

## What happens on instagram.com

While a cleanup job is running, CleanTrace opens Instagram pages in a tab of your browser and clicks the same buttons you would click yourself (for example "Delete" or "Unlike"). It acts through your normal, already signed-in browser session. It does not read cookies or tokens and does not call any private Instagram API. It only works on `https://www.instagram.com/`.

In **live scan** mode, CleanTrace reads your own "Your activity" comments list on Instagram, and opens your most recent likes from "Your activity" one by one (up to the number you choose, with a short or a longer pause between them) to see which posts belong to the target account. With the slower method it instead opens the target account's recent posts one by one and reads whether you liked them and which comments were written by the username you entered. This step only reads; nothing is changed until you tick items and start cleaning. The results stay in the extension's local storage.

If something is not recognised, you can download a **debug report** (a JSON file) and choose to send it to the developer yourself. It contains page paths, element counts and the labels of Instagram's buttons and icons. It never contains comment text, your own username, passwords or cookies, and the extension never sends it anywhere on its own.

## Network requests

The published extension makes **no network requests of its own**. The only requests that happen are the normal page loads of `instagram.com` in the tab it controls, which are the same requests your browser makes when you browse Instagram.

The source code contains an optional, disabled-by-default feature to refresh the selector configuration from a read-only HTTPS address. It is **not configured** in the published build. If it were ever enabled, it would only download a public JSON file, send no cookies or personal data, and validate the file before use. Any change to this would be announced in an update to this policy.

## Permissions

| Permission | Use |
| --- | --- |
| `sidePanel` | Shows the CleanTrace interface in Chrome's side panel |
| `storage` | Saves settings and safety counters locally |
| `tabs` | Opens and tracks the single Instagram tab used for cleanup, and pauses if you close it or navigate away |
| `alarms` | Resumes the job after a cool-down or rate-limit pause |
| Host access to `https://www.instagram.com/*` | Runs the cleanup steps and shows the small status indicator on Instagram pages |

## Data retention and deletion

Data remains on your device until you delete it. You can remove everything at any time:

- **Settings → Wipe all local data** deletes every job, found item, log and setting.
- Uninstalling the extension deletes all of its storage automatically.

## Children

CleanTrace is not directed at children under 13 and does not knowingly process their data.

## Changes

If this policy changes, the new version will be published with the extension update and the date above will change.

## Contact

Questions about this policy: _[developer contact email: fill in before store submission]_.
