# CleanTrace

Local-first Chrome extension (Manifest V3) for auditing and removing your own Instagram traces linked to a target @username. No passwords, no servers. See `CLAUDE.md` for the architecture and security rules.

## Development

```bash
npm install
npx tsc --noEmit   # type check
npm test           # unit tests (Vitest + jsdom)
npm run build      # production build into dist/
```

## Load in Chrome

1. Run `npm run build`.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the `dist/` folder.
4. Click the CleanTrace toolbar icon to open the side panel.

## Layout

```
src/
  background/service-worker.ts   MV3 service worker: side panel behavior, message routing
  content/index.ts               content script for instagram.com (Shadow DOM mount)
  content/mount.ts               closed Shadow DOM host scaffold
  sidepanel/                     Vue 3 + Tailwind side panel
  shared/messaging/              zod-validated request/response/event protocol
  shared/types/  shared/utils/  shared/selectors/
public/manifest.json  public/icons/
tests/messaging.test.ts
```

The content script is built separately as a single IIFE (`vite.content.config.ts`) because static MV3 content scripts cannot load ES modules.
