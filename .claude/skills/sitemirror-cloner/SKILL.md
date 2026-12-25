---
name: sitemirror-cloner
description: Run the sitemirror-cloner pipeline to clone a public website into a Next.js App Router project, read its reports, and fix common failures.
---

# sitemirror-cloner

Clone a public site into an editable Next.js app and verify the result. Work in the repo root (this skill is a copy; the tool lives in the `sitemirror-cloner` repo).

## Quick start

```bash
npm install                                  # once, in the repo root
npm run clone -- https://example.com ./out   # capture + generate + build + verify
```

The main run does all four steps and prints a per-page pass/fail summary. Use these flags to bound big sites: `--max-pages`, `--max-depth`, `--max-assets`. The experimental `--puck` flag is disabled pending dependency and generated-app verification.

## What each script does

- `bin/sitemirror-cloner.js` - CLI. `<url> [outDir]` clones; `verify <appDir>` re-verifies a built app.
- `src/capture.js` - Playwright Chromium: enumerates routes (sitemap.xml + same-origin link crawl), captures rendered pages, records bounded static asset hints and retrieves their bodies using an independent bounded transport, and extracts section skeletons in-page (`src/extract.js` runs inside the browser).
- `src/generate.js` - writes the Next.js app: `app/<route>/page.tsx` per page, `components/sitemirror/*.tsx` (one per section type, props for varying slots), `data/pages/*.json` (typed page data), `app/globals.css` (site CSS rewritten to `/assets/...`), assets under `public/assets/`.
- `src/plan.js` - groups captured blocks into components; identical slots are baked into JSX, varying slots become props, repeated siblings become `itemsN` array props.
- `src/components.js` - converts token skeletons (`{{t:text0}}`, `{{a:asset0}}`, `<!--sitemirror-group:0-->`) into JSX.
- `src/verify.js` - text similarity (word-bigram Dice) + visual diff (pixelmatch on 1440px and 390px screenshots).
- `src/puck.js` - optional Puck config + page data.
- `scripts/e2e.js` - whole pipeline against https://eleventy-base-blog.netlify.app; run with `npm run test:e2e`.
- `packages/sitemirror-mcp/` - our MIT crawler/MCP package (URL helpers, asset naming, design tokens). Do not break its tests.

## Files to read after a run

- `<app>/clone-report.json` - pages, failed pages, components with their props, totals.
- `<app>/verify-report.json` - per-page text score and visual diff ratios.
- `<app>/data/site.json` - header/footer layout data.

## Fixing failures

- **Playwright says "Executable doesn't exist"** - run `npx playwright install chromium`. In this VM browsers live in `.cache/playwright`; the tool sets `PLAYWRIGHT_BROWSERS_PATH` itself via `src/pwinit.js`.
- **Chromium crashes with SIGTRAP / font errors** - the VM lacks system libraries. `src/pwinit.js` points `LD_LIBRARY_PATH` and `FONTCONFIG_FILE` at `.cache/apt/libs` and `.cache/fonts.conf`; keep those caches.
- **`next build` type errors in generated JSX** - usually an unescaped brace or unknown attribute in `components/sitemirror/*.tsx`. Regenerate first (source of truth is the capture); if it persists, fix the generated file directly.
- **Text score below 0.8** - open `verify-report.json`, compare live vs clone text for that route. Common causes: lazy-loaded content missed after the bounded readiness wait, or a page whose header/footer was not outside `<main>`.
- **Visual match below 0.65** - check `globals.css` made it into the build (all stylesheets concatenated) and that `public/assets` is not missing files the CSS references.
- **Sitemap-heavy sites** - `mergeRoutes` caps pages; raise `--max-pages` for full sites, or pass a deeper `--max-depth` for crawls without a sitemap.

## Fidelity thresholds

PASS needs text >= 0.8 per page and visual match (1 - diff ratio) >= 0.65 at both 1440px and 390px. Tune in `src/verify.js` (`textThreshold`, `visualThreshold`).

## Courtesy

Clone only what you may copy. The cloned content and design stay the property of their owner.

Generated apps are intentionally static study copies: external/uncaptured resource URLs are neutralized, scripts/hydration/connect/forms/frames are disabled by response policy, and verification checks served policy headers. Do not remove the CSP or claim interactive reproduction without independent security and behavior validation.
