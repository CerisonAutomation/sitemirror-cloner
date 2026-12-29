# SiteMirror MCP

A keyless website cloner that runs as an MCP server. Point an agent at a public
page, and it copies the pages and files to your machine, rewrites every link to
a relative path, and serves the copy on localhost.

No API key. No account. No AI model. No tokens spent. It is plain Node.js and
the built-in `fetch`.

```
mirror_site    -> copies pages, CSS, JS, images and fonts to a folder
design_tokens  -> reads the colours, fonts, sizes and radii a page uses
list_clones    -> lists copies you already have
serve_clone    -> serves one copy at http://127.0.0.1:<port>/
stop_preview   -> stops that server
delete_clone   -> deletes a copy (needs confirm: "delete")
```

## What it is good for

- Reading a reference site offline, on a plane, or after it changes.
- Pulling the real CSS and typography of a page so you can write a new design
  with the same feel, instead of guessing the hex values.
- Archiving a page you must be able to prove later.

## What it is not

- It is not a way to republish someone else's site. The copy is for reading and
  reference. The design and the words belong to their owners.
- It does not turn a page into clean React or Vue components. It keeps the HTML
  as it is. If you want components, read the copy and write them yourself.
- It does not run JavaScript. A page that paints itself in the browser (React,
  Next.js client apps, Shopify themes with lazy sections) will look thin in the
  copy. Server-rendered pages come through well.

## Install

Node 22 or newer and pinned dependencies. MCP messages are limited to 128 KiB per JSON-RPC line; tool arguments are checked against declared types and one tool call may be active at a time.

```bash
git clone https://github.com/CerisonAutomation/sitemirror-cloner.git
cd sitemirror-cloner
npm ci --ignore-scripts
```

The workspace uses `ipaddr.js` for address classification and `undici` for connection-time DNS validation.

## Add it to your agent

### Claude Code

```bash
claude mcp add sitemirror -- node /absolute/path/to/sitemirror-mcp/bin/sitemirror-mcp.js
```

### Codex, Cursor, VS Code and other MCP clients

Add this to the client's MCP config file (`~/.codex/config.toml`,
`.cursor/mcp.json`, `.vscode/mcp.json`):

```json
{
  "mcpServers": {
    "sitemirror": {
      "command": "node",
      "args": ["/absolute/path/to/sitemirror-mcp/bin/sitemirror-mcp.js"]
    }
  }
}
```

Restart the client, then ask it to mirror a site.

## Use

Ask the agent, in plain words:

> Mirror https://example.com, 10 pages deep, and open it.

Or call the tool yourself:

```json
{ "name": "mirror_site", "arguments": { "url": "https://example.com/", "maxPages": 20, "maxDepth": 2 } }
```

The answer names the folder and the start page. Example:

```json
{
  "summary": "Copied 10 pages and 35 files (3.82 MB) in 0.6s.",
  "name": "chatstackstudio-20261214-153000",
  "dir": "~/.sitemirror/clones/chatstackstudio-20261214-153000",
  "startPage": "index.html",
  "totals": { "pages": 10, "assets": 35, "bytes": 4005000, "failures": 4 }
}
```

## Where copies go

`.sitemirror/clones/<name>/` under the current working directory by default. Set `SITEMIRROR_HOME` to change it.

Inside each copy:

```
index.html            the start page, links already relative
<path>/index.html     one file per page
assets/<host>/...     CSS, JS, images, fonts
mirror-report.json    every page, every file, every failure
sitemap.txt           the pages that were copied
```

## Settings

| Tool | Setting | Default | Meaning |
| --- | --- | --- | --- |
| mirror_site | `maxPages` | 20 | Pages to copy (1-200) |
| mirror_site | `maxDepth` | 2 | Link levels to follow (0-6) |
| mirror_site | `maxAssets` | 300 | Files to copy (0-3000) |
| mirror_site | `respectRobots` | true | Skip paths robots.txt disallows |
| mirror_site | `keepQuery` | false | Keep `?query` when following links |

## Prove it works

```bash
npm test              # 16 unit/security tests, synthetic localhost fixtures
npm run selftest      # 25 end-to-end checks against a local fixture site
node scripts/real-check.mjs https://example.com/
```

`selftest` starts the MCP server as a child process, speaks the protocol over
stdio, then fetches the copy over HTTP and checks that every CSS file and image
answers 200.

## How it works

1. Parse the start origin robots.txt using the pinned robots parser (user-agent, Allow/Disallow and wildcard rules). Missing 404/410 is allowed; other fetch failures refuse a page crawl. Check every page redirect against the start origin and robots rules. This page crawl policy is not a robots certification for third-party asset hosts.
2. Breadth-first crawl, same origin only, bounded by pages and depth.
3. Collect every asset reference from HTML: `link`, `script`, `img`, `srcset`,
   `source`, `video`, `object`, `embed`, inline `style`, `<style>` blocks, and
   `og:image` style meta tags.
4. Download assets. Read each CSS file again for nested `url()` and `@import`.
5. Rewrite every reference to a path relative to the file that uses it.
6. Drop `integrity` and `crossorigin` attributes, since the files no longer come
   from the original origin.
7. Write `mirror-report.json`, `sitemap.txt` and a short `README.txt`.

## Rights and rules

Copy only what you may copy. A mirror of a public page is fine for reading,
research, review and keeping a record. It is not a licence to clone a site and
ship it as your own. Keep the original copyright notice in the copy. Do not use
it to get around a paywall or a login.

## Licence

MIT.

## Safety defaults

Only public HTTP(S) addresses are fetched; redirect targets are checked independently and DNS results are validated before the connection. Response limits are streamed (not checked after a complete download), and each mirror shares a hard 128 MiB response-body download budget across pages, robots.txt and assets, including chunks from partial responses. The budget is debited before retaining chunks; subsequent asset batches are not started once exceeded. This is not a total process-heap limit. `SITEMIRROR_FIXTURE_ORIGIN` permits one exact `http://127.0.0.1:<port>` fixture origin for an operator's local tests. Never set it on an untrusted service.

New mirrors require new folders; the MCP interface does not accept a filesystem destination. Serve and delete accept only managed direct child clone directories, and delete needs an explicit name plus confirmation. The preview is loopback-only, rejects traversal and symlink escapes, disables scripts/forms and external resource requests, and returns 404 for missing files. It is a static study preview, not an interactive replica. Do not open downloaded HTML directly outside these protections. Local filesystem races and network-layer egress controls remain the operator's responsibility.
