// Skeleton HTML -> JSX conversion and section component planning
// for sitemirror-cloner (MIT, CerisonAutomation).
//
// A "skeleton" is captured HTML where variable content was replaced with
// tokens: {{t:textN}} for text, {{a:assetN}} / {{a:linkN}} for attributes,
// <!--sitemirror-group:N--> for runs of identical siblings.

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

const ATTR_MAP = new Map(Object.entries({
  class: 'className',
  for: 'htmlFor',
  srcset: 'srcSet',
  colspan: 'colSpan',
  rowspan: 'rowSpan',
  charset: 'charSet',
  datetime: 'dateTime',
  tabindex: 'tabIndex',
  readonly: 'readOnly',
  maxlength: 'maxLength',
  minlength: 'minLength',
  autocomplete: 'autoComplete',
  spellcheck: 'spellCheck',
  contenteditable: 'contentEditable',
  accesskey: 'accessKey',
  crossorigin: 'crossOrigin',
  novalidate: 'noValidate',
  autofocus: 'autoFocus',
  playsinline: 'playsInline',
  usemap: 'useMap',
  'accept-charset': 'acceptCharset',
  'http-equiv': 'httpEquiv',
  'xlink:href': 'xlinkHref',
  itemid: 'itemID',
  itemprop: 'itemProp',
  itemref: 'itemRef',
  itemscope: 'itemScope',
  itemtype: 'itemType'
}));

function camel(name) {
  return name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

// HTML attributes that are valid as bare boolean JSX attributes.
const BOOLEAN_ATTRS = new Set([
  'disabled', 'checked', 'required', 'multiple', 'readOnly', 'selected', 'open', 'autoFocus',
  'hidden', 'controls', 'loop', 'muted', 'playsInline', 'noValidate', 'formNoValidate',
  'itemscope', 'itemScope', 'reversed', 'default'
]);

function parseStyleAttr(css) {
  const out = [];
  for (const decl of css.split(';')) {
    const idx = decl.indexOf(':');
    if (idx < 1) continue;
    const prop = decl.slice(0, idx).trim();
    const value = decl.slice(idx + 1).trim();
    if (!prop || !value || prop.startsWith('--')) continue;
    const key = /^[a-zA-Z]+(-[a-zA-Z]+)*$/.test(prop) ? camel(prop) : null;
    if (key) out.push(`${key}: ${JSON.stringify(value)}`);
  }
  return `{ ${out.join(', ')} }`;
}

function unescapeEntities(s) {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

function renderAttrs(raw) {
  const attrs = [];
  const re = /([:\w.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(raw))) {
    const rawName = m[1];
    const value = m[2] ?? m[3] ?? '';
    if (rawName === 'style') {
      if (value.includes('{{a:')) continue; // dynamic style stays in the data layer
      const parsed = parseStyleAttr(unescapeEntities(value));
      if (parsed !== '{  }') attrs.push(`style={${parsed}}`);
      continue;
    }
    const name = ATTR_MAP.get(rawName) || ATTR_MAP.get(rawName.toLowerCase())
      || (rawName.includes('-') && !rawName.startsWith('data-') && !rawName.startsWith('aria-') ? camel(rawName) : rawName);
    const token = value.match(/^\{\{[at]:([\w.]+)\}\}$/);
    if (token) attrs.push(`${name}={${token[1]}}`);
    else if (/^(tabIndex|size|rows|cols|span|start|colSpan|rowSpan|maxLength|minLength)$/.test(name) && /^\d+$/.test(value)) attrs.push(`${name}={${value}}`);
    else if (value === '' && BOOLEAN_ATTRS.has(name)) attrs.push(name);
    else attrs.push(`${name}="${value.replace(/&quot;/g, '"').replace(/"/g, '&quot;')}"`);
  }
  return attrs;
}

/** Convert a token skeleton HTML string into a JSX fragment string. */
export function skeletonToJsx(skeletonHtml, groupsById = new Map()) {
  const re = /<!--([\s\S]*?)-->|<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|([^<]+)/g;
  const emitGroup = (id) => {
    const group = groupsById.get(id);
    if (!group) return '{null}';
    const inner = skeletonToJsx(group.itemSkeletonHtml, groupsById).trim();
    const list = group.propName || 'items';
    return `\n        {(${list} ?? []).map((item: Record<string, string>, i${id}: number) => (\n          <Fragment key={i${id}}>${inner}</Fragment>\n        ))}\n      `;
  };
  let out = '';
  const stack = [];
  let m;
  while ((m = re.exec(skeletonHtml))) {
    if (m[1] !== undefined) {
      const gm = m[1].match(/^sitemirror-group:(\d+)$/);
      if (gm) out += emitGroup(gm[1]);
      continue;
    }
    if (m[6] !== undefined) {
      const text = unescapeEntities(m[6].replace(/\{\{t:([\w.]+)\}\}/g, '\u0001$1\u0001'))
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/\{/g, '&#123;').replace(/\}/g, '&#125;')
        .replace(/\s+/g, ' ');
      out += text;
      continue;
    }
    const closing = m[2] === '/';
    const tag = m[3].toLowerCase();
    const rawAttrs = m[4] || '';
    const selfClosed = m[5] === '/';
    if (closing) {
      out += `</${stack.pop() || tag}>`;
      continue;
    }
    const attrs = renderAttrs(rawAttrs).join(' ');
    if (VOID_TAGS.has(tag) || selfClosed) out += `<${tag}${attrs ? ' ' + attrs : ''} />`;
    else { stack.push(tag); out += `<${tag}${attrs ? ' ' + attrs : ''}>`; }
  }
  while (stack.length) out += `</${stack.pop()}>`;
  return out.replace(/\u0001([\w.]+)\u0001/g, (_, name) => `{${name}}`);
}
