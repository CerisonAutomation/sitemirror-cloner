// Skeleton HTML -> JSX conversion and section component planning
// for sitemirror-cloner (MIT, CerisonAutomation).
//
// A "skeleton" is captured HTML where variable content was replaced with
// tokens: {{t:textN}} for text, {{a:assetN}} / {{a:linkN}} for attributes,
// <!--sitemirror-group:N--> for runs of identical siblings.

const BLOCKED_TAGS = new Set(['script','style','link','noscript','template','iframe','frame','frameset','object','embed','applet','meta','base','form','foreignobject','animate','animatemotion','animatetransform','set']);
const BLOCKED_ATTRIBUTES = new Set(['dangerouslysetinnerhtml','srcdoc','action','formaction','ping','autofocus','is','nonce','integrity','crossorigin']);
const SAFE_TOKEN = /^(?:item\.)?(?:text|heading|asset|link)\d+$/;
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
    .replace(/&#39;/g, "'").replace(/&#123;/g, '{').replace(/&#125;/g, '}').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

function renderAttrs(raw, allowedTokens) {
  const attrs = [];
  const re = /([:\w.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(raw))) {
    const rawName = m[1];
    const value = m[2] ?? m[3] ?? '';
    if (rawName.toLowerCase().startsWith('on') || BLOCKED_ATTRIBUTES.has(rawName.toLowerCase())) continue;
    if (rawName === 'style') {
      if (value.includes('{{a:')) continue; // dynamic style stays in the data layer
      const parsed = parseStyleAttr(unescapeEntities(value));
      if (parsed !== '{  }') attrs.push(`style={${parsed}}`);
      continue;
    }
    const name = ATTR_MAP.get(rawName) || ATTR_MAP.get(rawName.toLowerCase())
      || (rawName.includes('-') && !rawName.startsWith('data-') && !rawName.startsWith('aria-') ? camel(rawName) : rawName);
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name)) continue;
    const token = value.match(/^\{\{[at]:([\w.]+)\}\}$/);
    if (token && SAFE_TOKEN.test(token[1]) && allowedTokens.has(token[1])) attrs.push(`${name}={${token[1]}}`);
    else if (/^(tabIndex|size|rows|cols|span|start|colSpan|rowSpan|maxLength|minLength)$/.test(name) && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))) attrs.push(`${name}={${Number(value)}}`);
    else if (value === '' && BOOLEAN_ATTRS.has(name)) attrs.push(name);
    else attrs.push(`${name}="${value.replace(/&quot;/g, '"').replace(/"/g, '&quot;')}"`);
  }
  return attrs;
}

/** Convert a token skeleton HTML string into a JSX fragment string. */
export function skeletonToJsx(skeletonHtml, groupsById = new Map(), allowedTokens = new Set(), activeGroups = new Set()) {
  const escapeText = text => unescapeEntities(text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/\{/g, '&#123;').replace(/\}/g, '&#125;').replace(/\s+/g, ' ');
  const renderText = text => {
    let output = '';
    let offset = 0;
    for (const token of text.matchAll(/\{\{t:([\w.]+)\}\}/g)) {
      output += escapeText(text.slice(offset, token.index));
      const name = token[1];
      output += SAFE_TOKEN.test(name) && allowedTokens.has(name) ? `{${name}}` : escapeText(token[0]);
      offset = token.index + token[0].length;
    }
    return output + escapeText(text.slice(offset));
  };
  const re = /<!--([\s\S]*?)-->|<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|([^<]+)/g;
  const emitGroup = (id) => {
    const group = groupsById.get(id);
    if (!group) return '{null}';
    if (activeGroups.has(id) || !/^items\d+$/.test(group.propName || '')) throw new Error('Invalid or recursive component group');
    const itemTokens = new Set((group.itemNames || []).map(name => `item.${name}`));
    const inner = skeletonToJsx(group.itemSkeletonHtml, groupsById, itemTokens, new Set([...activeGroups, id])).trim();
    const list = group.propName;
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
      out += renderText(m[6]);
      continue;
    }
    const closing = m[2] === '/';
    const tag = m[3].toLowerCase();
    if (BLOCKED_TAGS.has(tag)) throw new Error(`Active HTML tag refused in generated component: ${tag}`);
    const rawAttrs = m[4] || '';
    const selfClosed = m[5] === '/';
    if (closing) {
      out += `</${stack.pop() || tag}>`;
      continue;
    }
    const attrs = renderAttrs(rawAttrs, allowedTokens).join(' ');
    if (VOID_TAGS.has(tag) || selfClosed) out += `<${tag}${attrs ? ' ' + attrs : ''} />`;
    else { stack.push(tag); out += `<${tag}${attrs ? ' ' + attrs : ''}>`; }
  }
  while (stack.length) out += `</${stack.pop()}>`;
  return out;
}
