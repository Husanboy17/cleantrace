# Chrome Web Store listing: CleanTrace v1.0.1

Use this file as the source for the Chrome Web Store Developer Dashboard. Fill in the bracketed fields before submitting.

## Basics

- **Name:** CleanTrace
- **Summary (max 132 chars):** Find and remove your own Instagram comments, DM shares, likes and reposts linked to one account. Local-only, no passwords.
- **Category:** Productivity → Tools
- **Language:** English (UI also available in Uzbek and Russian)
- **Package:** `release/cleantrace-v1.0.1.zip` (produced by `npm run package`)

## Description

CleanTrace helps you clean up your own Instagram history connected to one specific account.

Pick a target @username, import the data export Instagram gives you (Settings → Your activity → Download your information, JSON format), and CleanTrace builds a list of everything that links you to that account:

- Comments you left on their posts
- Their posts, reels and stories you shared in DMs
- Their posts you liked
- Their posts you reposted

Review the list, choose what to remove, and let CleanTrace work through it in an Instagram tab at a careful, human pace. You can pause or stop at any time, and export a CSV or HTML report of everything that was done.

**Private by design**

- Runs 100% on your computer. No servers, no accounts, no analytics.
- Never asks for or reads your password, cookies or tokens. It uses the Instagram session you are already signed in to, just like you would.
- Your data export is read locally and never uploaded.
- One-click "Wipe all local data".

**Safe pace**

- Built-in rate limits, random pauses and automatic back-off if Instagram slows things down.
- Stops automatically if you close the tab or navigate away.

CleanTrace only removes activity from your own account. It cannot affect other people's content. CleanTrace is not affiliated with or endorsed by Instagram or Meta.

## Single purpose

CleanTrace has a single purpose: helping the user find and remove their own Instagram activity (comments, DM shares, likes, reposts) related to a username they choose.

## Permission justifications

| Permission | Justification for reviewers |
| --- | --- |
| `sidePanel` | The whole user interface (setup, review, progress, settings) is a side panel so it can stay open next to the Instagram tab it controls. |
| `storage` | Stores user settings, the rate-limiter state and the cached selector configuration in `chrome.storage.local`. Nothing is synced or sent anywhere. |
| `tabs` | Opens one dedicated Instagram tab for cleanup, navigates it to each item's URL, and listens for that tab being closed or navigated away so the job pauses safely. |
| `alarms` | Resumes a paused job after a cool-down or rate-limit back-off, which can last longer than the service worker stays alive. |
| Host permission `https://www.instagram.com/*` | The content script finds and clicks the user's own Delete/Unlike/Remove buttons on Instagram pages and shows a small status indicator (in a Shadow DOM). No other site is accessed. |

**Remote code:** No. All code is bundled in the package; the CSP is `script-src 'self'; object-src 'self'`. No `eval`, no remote scripts.

## Data usage disclosures (Privacy practices tab)

- **Collected data types:** none. Tick no boxes.
- Certify: does not sell data to third parties; does not use or transfer data for purposes unrelated to the single purpose; does not use or transfer data to determine creditworthiness or for lending.
- **Privacy policy URL:** _[public URL of PRIVACY_POLICY.md]_

## Assets checklist

- [ ] Icon 128×128 (`public/icons/icon-128.png`)
- [ ] At least 1 screenshot, 1280×800 or 640×400 (suggested: Setup step, Review list, Run step with progress, exported HTML report)
- [ ] Small promo tile 440×280 (optional)
- [ ] Privacy policy published at a public URL
- [ ] Developer contact email verified in the dashboard

## Pre-submission checks

1. `npx tsc --noEmit`, `npm test`, `npm run package` all pass.
2. Load `dist/` unpacked in `chrome://extensions` and run a small job on a test account.
3. Verify the uz/ru Instagram button labels on the live site (they are not yet confirmed).
4. Confirm the version in `public/manifest.json` matches the release ZIP name.
