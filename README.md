# sitemirror-cloner

Converts authorized website references into an editable, static Next.js App Router project. It captures rendered pages, organizes reusable sections and checks the generated output against the source.

The recorded project provenance describes a clean-room implementation. The repository is MIT-licensed and includes its own older MIT-licensed crawler as a workspace package under `packages/sitemirror-mcp`. See the licence section for third-party website content boundaries.

## What it does

`sitemirror-cloner <url>` runs four steps:

1. **Enumerate routes** - sitemap.xml (including sitemap indexes) plus a same-origin link crawl of rendered pages.
2. **Capture rendered pages** - headless Chromium (Playwright), so JavaScript-driven sites come through. Records bounded static asset URLs (CSS, images, fonts and media), then re-fetches them through the public-only streaming downloader; browser response bodies, XHR, cookies and scripts are not copied.
3. **Generate a Next.js app** - one route folder per page (including paths like `/service/bank-accountopening/`), a shared layout with the site's header and footer, `app/globals.css` with all site CSS rewritten to local paths, downloaded assets in `public/assets/`, and page content as typed data in `data/pages/*.json`. Page content renders through **reusable section components**: the capturer detects repeated sections and repeated child patterns (card grids, list items) and generates one component per section type with props for anything that varies between pages. Local fonts come from the rewritten `@font-face` rules.
4. **Verify** - a content-fidelity check (normalized text similarity of live page vs clone) and a visual diff (full-page screenshots of live vs clone at 1440px and 390px, compared with pixelmatch), with a per-page pass/fail summary written to `verify-report.json`.

The experimental Puck exporter is disabled until its generated application dependency integration is verified.

## Install and use

```bash
npm ci
npx playwright install chromium
SITEMIRROR_TRUSTED_BROWSER=1 npm run clone -- https://example.com ./cloned-site
# or:
SITEMIRROR_TRUSTED_BROWSER=1 npx sitemirror-cloner https://example.com ./cloned-site
```

Options:

| Flag | Meaning | Default |
| --- | --- | --- |
| `--max-pages N` | pages to capture | 20 |
| `--max-depth N` | crawl depth | 2 |
| `--max-assets N` | asset cap | 800 |
| `--puck` | disabled; fails before capture | off |
| `--verify` | built into the main run | on |

The generated app is a normal Next.js project:

```bash
cd cloned-site
npm ci
npm run dev       # http://localhost:3000
npm run build && npm start
```

Verify an existing generated app (must be built first):

```bash
SITEMIRROR_TRUSTED_BROWSER=1 npm run verify -- ./cloned-site
```

## Tests

```bash
npm test          # unit tests (routes, links, section planning, JSX) + sitemirror-mcp package tests
npm run test:e2e  # full pipeline against a synthetic loopback fixture
```

## Verification contract
- A missing or non-successful HTTP page fails the capture/verification rather than being accepted as valid content.
- Visual mismatch includes changed pixels in the overlapping area **and all non-overlapping image area**. A missing page body or breakpoint width mismatch can't be hidden by cropping.
- Text comparison is Unicode-aware; it is a heuristic, not semantic translation or a full CJK tokenizer.
- Verification requires at least one route and viewport. The CLI exits non-zero on verification failures, including absent/weakened static response CSP or missing nosniff/no-referrer headers. Original source URLs are preserved separately from sanitized generated routes.
- Run the automated tests with `npm ci && npm test` (Node 22+). Tests for visual comparison use synthetic PNGs and don't require a browser or external website.

## Deployment boundary
This is a developer CLI for authorized sites. Do not expose it directly as an unrestricted network-facing crawler: isolate its execution, restrict network egress, and use only a disposable output directory. Review generated content and assets before publication, and serve generated study pages on an isolated origin (not alongside unrelated privileged services). The default end-to-end command uses a synthetic loopback fixture, with browser installation as a prerequisite.

## Agents

`SKILL.md` (copies at `.claude/skills/sitemirror-cloner/SKILL.md` and `.codex/skills/sitemirror-cloner/SKILL.md`) walks an agent through the pipeline: what each script does, how to read the reports, and how to fix common failures (playwright browsers missing, low fidelity scores, build errors in generated JSX).

## Limits

- Generated pages are intentionally static study copies, not interactive replicas. External links are neutralized; unmapped asset references use a local transparent placeholder. CSS imports and common unmapped CSS URLs are neutralized; the response CSP provides an independent deny-by-default resource policy. React hydration and development hot reload are intentionally blocked. Interactive behaviour is not reimplemented. Scripts, forms, frames, objects and other listed active elements are removed from captured components; event handlers and unsafe URL schemes are stripped. Buttons may remain as inert markup. Generated output is not a comprehensive sanitization or browser isolation boundary.
- Pages that differ structurally get their own component; heavy reuse needs sites with genuinely repeated sections.
- Fidelity scores are a guide, not a guarantee; check `verify-report.json` and the screenshots.
- Client-side-rendered SPAs are captured after DOM readiness and a bounded network-idle wait; content behind auth or lazy-loaded below the fold may be missed.

## Licence and courtesy note

MIT - see `LICENSE` (Copyright (c) 2026 CerisonAutomation) and `packages/sitemirror-mcp/LICENSE` for the upstream package. Clone only what you may copy: the cloned site's content and design remain the property of their owner. Publish a clone only if you have the right to use it.


**29 December 2026 re-verification:** a clean locked dependency install and the full synthetic `npm test` gate on Node 24.24.0 passed 41 cloner tests, 16 bundled MCP tests and 25 fixture protocol checks. The macOS fixture now compares physical paths, retaining all traversal and symlink rejection checks. No external website was crawled. Full fresh browser/generated-site E2E and hosted CI remain unverified.

## Security boundary and verification

- The static MCP mirror uses bounded streaming downloads, validates each redirect and pins public DNS answers at socket connection time. It rejects private/special IP destinations, credentials in URLs and mixed private/public DNS results. This is an application-level control, not a substitute for an egress firewall.
- The rendered CLI executes website code in Chromium and **does not have equivalent network isolation**. It is disabled by default; `SITEMIRROR_TRUSTED_BROWSER=1` is an explicit operator opt-in for an authorized, trusted target **inside an isolated environment with network egress controls**. Do not expose it as an untrusted multi-tenant web service. Do not use this flag to process arbitrary URLs.
- Generation refuses a partial/empty capture and existing output folders. Choose a fresh destination every run. Failed generation is not a production release; review fidelity manually as well as running the automated checks.
- Use `npm ci --ignore-scripts && npm test` to exercise synthetic network, filesystem, verification and MCP stdio fixtures. The full browser pipeline requires separate Chromium installation and a sandbox with controlled egress.

### Reproducible browser smoke test

`npm run test:e2e` starts a synthetic two-page fixture on loopback, runs the actual CLI, installs/builds a generated Next.js app in a fresh temporary directory, starts Next on loopback and checks both page routes at desktop and mobile widths. Install the matching Playwright Chromium runtime first (`npx playwright install chromium`); to select a separately installed compatible browser, set `SITEMIRROR_CHROMIUM_PATH` to its absolute executable path. The default fixture explicitly grants its own loopback origin for testing; external `E2E_URL` targets require the trusted browser opt-in and separate authorization. The generated app and reports remain in the printed temporary directory for inspection. Generated apps receive a checked-in package lock with the tested direct versions and transitive resolution and use `npm ci`.

### Recorded local checks

The review iteratively hardened streaming budgets, process readiness, capture limits, URL validation and generated static output. The last offline regression run recorded 41/41 root tests, 16/16 MCP tests, and 25/25 MCP stdio checks passing on Node 24.24.0. Earlier browser runs were blocked by browser compatibility or a dependency-install deadline; the following later fixture run resolved the installation blocker.

Capture restricts browser request admission to GET/HEAD with 512 requests per page, a 128 MiB independent static-download budget, and bounded DOM/text/screenshot extraction. The generated Next configuration emits CSP, nosniff and no-referrer headers and verification checks the actual served headers. These controls are not comprehensive sanitization or browser isolation. Chromium process heap, page scripts, WebSockets and network egress still require external resource limits and a deny-by-default egress policy. Authentication-dependent assets and deferred resources may be missing.

### Completed local browser fixture (25 December 2026)

The exact `next@16.5.3` registry tarball (45,597,980 bytes) was fetched under a 60-second limit and its SHA-512 verified against the committed template lock before it was made available to npm's content cache. A new synthetic fixture run performed a fresh offline locked `npm ci --ignore-scripts` (29 packages; no reused node_modules), optimized Next 16.5.3 production build and TypeScript check. Generated lockfile SHA-256 matched the committed template: `ad11eb64f262e505fdb1d321205ef0972a59052caa419d42b0ff5c4ca9965ab2`.

| Fixture route | Text score | Visual match 1440px | Visual match 390px | Served static policy |
| --- | ---: | ---: | ---: | --- |
| / | 1.000 | 0.996361 | 0.985779 | PASS |
| /about/ | 1.000 | 0.997022 | 0.988279 | PASS |

All 2/2 captures and 2/2 verifications passed, including an independently restarted production Next server that returned the required CSP, nosniff and no-referrer headers on both routes. The fixture generated two static pages, three components, two sections and one CSS asset. The actual E2E command exited zero using Node 24.24.0, npm 11.21.3, explicit Chromium 141.0.7390.37 headless-shell compatibility binary, and offline npm after cache seeding. The exact runtime source matched commit `edb720804202ab426102d42089ac75433649a46d` (documentation-only subsequent change). No external site was captured. A matching Playwright browser/hosted CI and broad site fidelity remain release gates; Chromium process and network isolation requirements are unchanged.
