# CLAUDE.md — CleanTrace Project Constitution

## Product Overview
CleanTrace is a local-first, zero-credential Chrome Extension (Manifest V3) that helps users audit and safely remove Instagram digital traces (comments, DM shared reels/posts/stories, likes, reposts) linked to a specific target `@username`.

## Core Architecture & Tech Stack
- **Extension Standard:** Chrome Manifest V3 (`sidePanel`, `storage`, `tabs`, `alarms`).
- **Frontend:** Vue 3 (Composition API, `<script setup lang="ts">`), TypeScript (`strict: true`), Tailwind CSS.
- **Bundler & Testing:** Vite (multi-entry MV3 build), Vitest + jsdom.
- **Local Storage:** IndexedDB via `idb` (job queues, parsed archive index, audit logs) + `chrome.storage.local` (settings, rate-limiter state, cached selector config).
- **Archive Parsing:** `jszip` (100% client-side offline parsing of Meta JSON exports).
- **Validation:** `zod` for runtime validation of remote selector configs, Chrome messages, and archive payloads.

## Strict Security & Privacy Rules (Non-Negotiable)
1. **Zero-Credential Policy:** NEVER read, store, or transmit Instagram passwords, session cookies, CSRF tokens, or private user content to any external server.
2. **Minimal Permissions:** Host permissions restricted strictly to `https://www.instagram.com/*` (and optional read-only selector CDN if configured).
3. **XSS Prevention:** NEVER use `innerHTML`, `outerHTML`, `v-html`, `eval`, or `new Function`. Use safe DOM APIs (`textContent`, Vue templates).
4. **CSS Isolation:** Any UI injected into `instagram.com` MUST live inside a **Shadow DOM** root so Instagram styles never bleed in or out.
5. **No Fragile Selectors:** NEVER hardcode obfuscated Instagram CSS classes (e.g., `_ab8w`, `x1i10hfl`). Rely exclusively on semantic attributes (`aria-label`, `role`, `href`, `data-testid`, SVG paths) driven by the Selector Config registry.

## Coding Standards
- All code identifiers, filenames, types, and commit messages MUST be in English.
- Restrict inline comments strictly to non-obvious algorithms (e.g., UTF-8 mojibake decoding, jitter backoff math, DOM traversal edge cases). Do not write obvious comments.
- Keep modules small, pure, and testable; isolate DOM side effects behind adapters so business logic runs cleanly in Vitest.
- Zero hallucination: verify package versions via npm before importing; never invent undocumented Chrome APIs or Instagram internal endpoints.

## Verification Gate (Run Before Finishing Every Phase)
1. `npx tsc --noEmit` — zero TypeScript errors.
2. `npm test` — all unit tests pass.
3. `npm run build` — clean `dist/` directory loadable in `chrome://extensions`.
