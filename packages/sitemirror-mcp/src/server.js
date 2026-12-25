import { createInterface } from 'node:readline';
import { mirror } from './crawl.js';
import { designTokens } from './tokens.js';
import { listClones, resolveClone, deleteClone } from './clones.js';
import { startPreview, stopPreview, listPreviews } from './preview.js';

const VERSION = '0.1.0';
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const TOOLS = [
  {
    name: 'mirror_site',
    title: 'Mirror a website to disk',
    description: 'Download a public website (pages, CSS, JS, images, fonts) into a local folder and rewrite every link to a relative path. Works offline afterwards. Keyless: no API key, no account, no AI. Respects robots.txt by default.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Start page, e.g. https://example.com/' },
        maxPages: { type: 'integer', minimum: 1, maximum: 200, description: 'How many pages to copy. Default 20.' },
        maxDepth: { type: 'integer', minimum: 0, maximum: 6, description: 'How many link levels to follow. Default 2.' },
        maxAssets: { type: 'integer', minimum: 0, maximum: 3000, description: 'How many files (CSS, JS, images, fonts) to copy. Default 300.' },
        name: { type: 'string', description: 'Folder name for the copy. Default host plus a timestamp.' },
        keepQuery: { type: 'boolean', description: 'Keep query strings when following links. Default false.' },
        respectRobots: { type: 'boolean', description: 'Skip paths that robots.txt disallows. Default true.' }
      },
      required: ['url']
    }
  },
  {
    name: 'design_tokens',
    title: 'Read the design tokens of a page',
    description: 'Fetch one page and its stylesheets, then list the colours, font stacks, type sizes, radii and shadows it uses, with counts. Keyless and read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Page to read, e.g. https://example.com/' },
        maxStylesheets: { type: 'integer', minimum: 1, maximum: 30, description: 'How many stylesheets to read. Default 10.' }
      },
      required: ['url']
    }
  },
  {
    name: 'list_clones',
    title: 'List local copies',
    description: 'List the website copies stored on this machine, newest first, with folder, page count and size.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'serve_clone',
    title: 'Serve a copy on localhost',
    description: 'Start a small static web server for one copy so it can be opened in a browser. Returns the URL.',
    inputSchema: {
      type: 'object',
      properties: {
        clone: { type: 'string', description: 'Copy name or full folder path. Default: the newest copy.' },
        port: { type: 'integer', minimum: 0, maximum: 65535, description: 'Port. Default 0 picks a free one.' }
      }
    }
  },
  {
    name: 'stop_preview',
    title: 'Stop a local preview',
    description: 'Stop one preview started by serve_clone.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
  },
  {
    name: 'delete_clone',
    title: 'Delete a copy',
    description: 'Delete one local copy and its files. Needs confirm set to the word delete.',
    inputSchema: {
      type: 'object',
      properties: {
        clone: { type: 'string', description: 'Copy name or full folder path' },
        confirm: { type: 'string', description: 'Must be the word delete' }
      },
      required: ['clone', 'confirm']
    }
  }
];

const INSTRUCTIONS = [
  'SiteMirror copies public web pages to this machine with no API key.',
  'Use mirror_site to copy a site, serve_clone to open it, design_tokens to learn its colours and fonts.',
  'A copy is for reading, study and reference. It is not a licence to republish someone else\'s site.'
].join(' ');

async function callTool(name, args = {}) {
  switch (name) {
    case 'mirror_site': {
      const { url, maxPages, maxDepth, maxAssets, name, keepQuery, respectRobots } = args;
      const report = await mirror({ url, maxPages, maxDepth, maxAssets, name, keepQuery, respectRobots });
      return {
        summary: `Copied ${report.totals.pages} pages and ${report.totals.assets} files (${(report.totals.bytes / 1024 / 1024).toFixed(2)} MB) in ${(report.durationMs / 1000).toFixed(1)}s.`,
        name: report.name,
        dir: report.outDir,
        startPage: report.pages[0]?.file || null,
        totals: report.totals,
        failures: report.failures.slice(0, 10),
        robotsBlocked: report.robotsBlocked.slice(0, 10)
      };
    }
    case 'design_tokens':
      return designTokens({ url: args.url, maxStylesheets: args.maxStylesheets });
    case 'list_clones':
      return { clones: await listClones(), previews: listPreviews() };
    case 'serve_clone': {
      const clone = await resolveClone(args.clone);
      const preview = await startPreview({ root: clone.dir, port: args.port ?? 0 });
      return { ...preview, clone: clone.name };
    }
    case 'stop_preview':
      return stopPreview(args);
    case 'delete_clone':
      return deleteClone(args.clone, args.confirm);
    default: {
      const error = new Error(`unknown tool: ${name}`);
      error.code = 'NO_TOOL';
      throw error;
    }
  }
}

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}

function replyError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

async function handle(message) {
  const { id, method, params } = message;
  if (method === 'initialize') {
    const asked = params?.protocolVersion;
    return reply(id, {
      protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
      capabilities: { tools: { listChanged: false }, resources: {}, prompts: {} },
      serverInfo: { name: 'sitemirror', version: VERSION },
      instructions: INSTRUCTIONS
    });
  }
  if (method === 'ping') return reply(id, {});
  if (method === 'tools/list') return reply(id, { tools: TOOLS });
  if (method === 'resources/list') return reply(id, { resources: [] });
  if (method === 'prompts/list') return reply(id, { prompts: [] });
  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments || {};
    if (!TOOLS.some((tool) => tool.name === name)) return replyError(id, -32602, `unknown tool: ${name}`);
    try {
      const result = await callTool(name, args);
      return reply(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: false });
    } catch (error) {
      return reply(id, { content: [{ type: 'text', text: `${error.code || 'ERROR'}: ${error.message}` }], isError: true });
    }
  }
  if (id === undefined || id === null) return undefined;
  return replyError(id, -32601, `method not found: ${method}`);
}

export function startServer() {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const text = line.trim();
    if (!text) return;
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      replyError(null, -32700, 'parse error');
      return;
    }
    try {
      await handle(message);
    } catch (error) {
      if (message?.id !== undefined) replyError(message.id, -32603, String(error.message || error));
    }
  });
  rl.on('close', () => process.exit(0));
  process.stderr.write(`[sitemirror] MCP server ${VERSION} ready on stdio\n`);
}
