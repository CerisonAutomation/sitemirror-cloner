// In-page extraction for sitemirror-cloner (MIT, CerisonAutomation).
// pageExtractSource() returns a self-contained function that runs inside a
// browser page via page.evaluate(). It walks the rendered DOM, detects
// repeated section blocks, and turns each block into a slot skeleton:
//   - text nodes become {{t:textN}} tokens (headings become {{t:headingN}})
//   - img/video/source src + srcset become {{a:assetN}} slots
//   - anchors become {{a:linkN}} slots
//   - runs of >=3 identical siblings collapse into <!--sitemirror-group:N-->
//     markers, with one item skeleton and per-item slot values

// Keep these helpers self-contained; pageExtractSource serializes them into
// Chromium. Limits apply before cloning the DOM or transferring it to Node.
export function assertDomBudget(root, { maxNodes = 20000, maxChars = 1_000_000, maxDepth = 100 } = {}) {
  const stack = [[root, 0]];
  let nodes = 0;
  let chars = 0;
  while (stack.length) {
    const [node, depth] = stack.pop();
    if (++nodes > maxNodes || depth > maxDepth) throw new Error('Rendered DOM exceeds node/depth budget');
    chars += node.nodeValue?.length || 0;
    for (const attr of node.attributes || []) chars += attr.name.length + attr.value.length;
    if (chars > maxChars) throw new Error('Rendered DOM exceeds character budget');
    if (stack.length + nodes + node.childNodes.length > maxNodes) throw new Error('Rendered DOM exceeds node budget');
    for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push([node.childNodes[i], depth + 1]);
  }
}
export function blockedTag(node) {
  return ['script', 'style', 'link', 'noscript', 'template', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'meta', 'base', 'form', 'foreignobject', 'animate', 'animatemotion', 'animatetransform', 'set'].includes(String(node.tagName || '').toLowerCase());
}
export function sanitizeElement(el) {
  if (blockedTag(el)) return false;
  for (const attr of [...el.attributes]) {
    const name = attr.name.toLowerCase();
    const value = attr.value.replace(/[\x00-\x20]/g, '').toLowerCase();
    const unsafeUrl = /^(javascript|vbscript|file|blob):/.test(value) || /^data:(text|application)\//.test(value);
    if (name.startsWith('on') || ['integrity', 'crossorigin', 'loading', 'fetchpriority', 'srcdoc', 'action', 'formaction', 'ping', 'autofocus'].includes(name) ||
        (['href', 'xlink:href', 'src', 'srcset', 'poster', 'data'].includes(name) && unsafeUrl)) el.removeAttribute(attr.name);
  }
  for (const node of [...el.childNodes]) if (node.nodeType === 8) node.remove();
  for (const child of [...el.children]) {
    if (!sanitizeElement(child)) child.remove();
  }
  return true;
}

const PAGE_SCRIPT = function extractPage() {
  const ASSET_SRC_ATTRS = { img: ['src', 'srcset'], source: ['src', 'srcset'], video: ['src', 'poster'], audio: ['src'], track: ['src'] };
  const counters = { text: 0, heading: 0, asset: 0, link: 0 };
  let groupCounter = 0;

  function cleanClasses(raw) {
    if (!raw) return [];
    return raw.split(/\s+/).filter(Boolean).filter((c) => !/\d/.test(c)).slice(0, 8);
  }

  function sigOf(el) {
    return [el.tagName.toLowerCase(), ...cleanClasses(el.getAttribute('class') || '')].join('.');
  }

  function resetCounters() {
    const saved = { ...counters };
    for (const k of Object.keys(counters)) counters[k] = 0;
    return saved;
  }

  // Walk a subtree, replacing variable content with tokens. collectOnly
  // reads values with the same traversal order without touching the DOM.
  function walk(el, into, opts) {
    const { prefix, collectOnly, heading } = opts;
    const tag = el.tagName.toLowerCase();
    const isHeading = heading || /^h[1-6]$/.test(tag);

    const srcAttrs = ASSET_SRC_ATTRS[tag];
    if (srcAttrs) {
      for (const attr of srcAttrs) {
        const value = el.getAttribute(attr);
        if (!value || value.startsWith('data:')) continue;
        const name = `asset${counters.asset++}`;
        into.push({ name, kind: 'asset', attr, value });
        if (!collectOnly) el.setAttribute(attr, `{{a:${prefix}${name}}}`);
      }
      return;
    }

    if (tag === 'a') {
      const href = el.getAttribute('href');
      if (href && !href.startsWith('data:') && href.trim() && !/^(mailto|tel|javascript):/i.test(href)) {
        const name = `link${counters.link++}`;
        into.push({ name, kind: 'link', attr: 'href', value: el.href || href });
        if (!collectOnly) el.setAttribute('href', `{{a:${prefix}${name}}}`);
      }
    }

    if (!collectOnly) detectGroups(el, into, opts);

    for (const node of [...el.childNodes]) {
      if (node.nodeType === 3) {
        const text = node.nodeValue.replace(/\s+/g, ' ').trim();
        if (!text) continue;
        const name = isHeading ? `heading${counters.heading++}` : `text${counters.text++}`;
        into.push({ name, kind: 'text', value: text });
        if (!collectOnly) {
          // keep leading/trailing spaces so words in adjacent inline
          // elements do not merge in the rendered JSX
          const raw = node.nodeValue;
          const lead = /^\s/.test(raw) ? ' ' : '';
          const trail = /\s$/.test(raw) ? ' ' : '';
          node.nodeValue = `${lead}{{t:${prefix}${name}}}${trail}`;
        }
      } else if (node.nodeType === 1) {
        if (blockedTag(node)) { if (!collectOnly) node.remove(); continue; }
        walk(node, into, { ...opts, heading: isHeading });
      } else if (node.nodeType === 8 && !collectOnly) {
        if (!/^sitemirror-group:/.test(node.nodeValue || '')) node.remove();
      }
    }
  }

  // Collapse runs of >=3 element siblings that share tag + cleaned classes.
  // The run is replaced by one <!--sitemirror-group:N--> marker.
  function detectGroups(parent, into, opts) {
    const kids = [...parent.children];
    if (kids.length < 3) return;
    let i = 0;
    while (i < kids.length) {
      const sig = sigOf(kids[i]);
      if (!sig.includes('.')) { i++; continue; }
      let j = i + 1;
      while (j < kids.length && sigOf(kids[j]) === sig) j++;
      if (j - i >= 3) {
        const id = groupCounter++;
        const saved = resetCounters();
        const member = kids[i];
        // item skeleton: first member with item-prefixed tokens
        const skelClone = member.cloneNode(true);
        walk(skelClone, into, { ...opts, prefix: 'item.', collectOnly: false });
        const itemSkeletonHtml = skelClone.outerHTML;
        resetCounters();
        // per-item values: same traversal, names must match the skeleton's
        const items = kids.slice(i, j).map((k) => {
          resetCounters();
          const vals = [];
          walk(k.cloneNode(true), vals, { ...opts, prefix: '', collectOnly: true });
          return vals;
        });
        Object.assign(counters, saved);
        into.push({ name: `g${id}`, kind: 'group', items, itemSkeletonHtml, sig });
        for (const k of kids.slice(i, j)) k.remove();
        const marker = document.createComment(`sitemirror-group:${id}`);
        parent.insertBefore(marker, kids[j] || null);
        i = j;
      } else {
        i++;
      }
    }
  }

  const body = document.body;
  if (!body) return null;
  assertDomBudget(document.documentElement);

  const title = document.title || '';
  const description = document.querySelector('meta[name="description" i]')?.getAttribute('content') || '';
  const lang = document.documentElement.getAttribute('lang') || '';
  const text = body.innerText || '';

  const styleTexts = [...document.querySelectorAll('style')].map((s) => s.textContent || '').filter((s) => s.trim());

  const assetHintUrls = [];
  const linkUrls = [];
  for (const el of document.querySelectorAll('*')) {
    const t = el.tagName.toLowerCase();
    for (const attr of ['src', 'srcset', 'poster', 'data']) {
      const v = el.getAttribute(attr);
      if (!v) continue;
      if (attr === 'srcset') for (const part of v.split(',')) { const u = part.trim().split(/\s+/)[0]; if (u) assetHintUrls.push(u); }
      else assetHintUrls.push(v.trim());
    }
    const style = el.getAttribute('style');
    if (style) for (const m of style.matchAll(/url\((['"]?)([^'")]+)\1\)/g)) assetHintUrls.push(m[2]);
    if (t === 'link') {
      const rel = (el.getAttribute('rel') || '').toLowerCase();
      if (rel.includes('icon') || rel.includes('stylesheet')) assetHintUrls.push(el.getAttribute('href') || '');
    }
    if (t === 'a' && el.href) linkUrls.push(el.href);
  }

  const root = body.querySelector('main') || body.querySelector('[role="main" i]') || body;
  // header/footer/nav that live outside the main content area are layout blocks
  const layoutEls = [...body.querySelectorAll('header, footer, nav')].filter((el) => {
    if (root === body) return false;
    if (root.contains(el) || el === root) return false;
    const ancestor = el.parentElement && el.parentElement.closest('header, footer, nav');
    return !ancestor || root.contains(ancestor);
  });
  const containers = [...layoutEls, ...root.children];
  const blocks = [];
  for (const block of (containers.length ? containers : [root])) {
    const role = /^(header|nav)$/.test(block.tagName.toLowerCase()) ? 'header'
      : block.tagName.toLowerCase() === 'footer' ? 'footer' : 'section';
    let target = block;
    // keep header/footer elements intact (their tag is the semantic anchor);
    // descend through single-child wrappers only for content sections
    if (role === 'section') {
      while (target.children.length === 1 && target.tagName !== 'MAIN' && !blockedTag(target) && !blockedTag(target.children[0])) target = target.children[0];
    }

    groupCounter = 0;
    const slots = [];
    if (blockedTag(target)) continue;
    const clone = target.cloneNode(true);
    if (!sanitizeElement(clone)) continue;
    walk(clone, slots, { prefix: '', collectOnly: false });

    blocks.push({
      sig: sigOf(target),
      role,
      skeletonHtml: clone.outerHTML,
      slots: slots.filter((s) => s.kind !== 'group'),
      groups: slots.filter((s) => s.kind === 'group').map((g) => ({ id: g.name, itemSkeletonHtml: g.itemSkeletonHtml, items: g.items, sig: g.sig })),
      text: (target.innerText || '').replace(/\s+/g, ' ').slice(0, 400)
    });
  }

  if (!blocks.length) throw new Error('No safe content blocks were extracted');
  const data = { title, description, lang, text, styleTexts, assetHintUrls, linkUrls, blocks };
  if (JSON.stringify(data).length > 500000) throw new Error('Rendered DOM output exceeds character budget');
  return data;
};

export function pageExtractSource() {
  return `(() => { ${assertDomBudget.toString()} ${blockedTag.toString()} ${sanitizeElement.toString()} return (${PAGE_SCRIPT.toString()})(); })()`;
}

export const PAGE_EXTRACT_FN = PAGE_SCRIPT;
