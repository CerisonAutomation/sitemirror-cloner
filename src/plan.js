// Section grouping and component planning for sitemirror-cloner
// (MIT, CerisonAutomation). Pure functions over captured page data.

function pascal(words) {
  return words
    .filter(Boolean)
    .map((w) => w.replace(/[^a-zA-Z0-9]/g, ''))
    .filter((w) => w)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join('');
}

/** Stable shape key: which slots and groups a block instance has. */
export function shapeKey(block) {
  const parts = block.slots.map((s) => `${s.kind}:${s.name}`);
  for (const g of block.groups) {
    parts.push(`group:${g.id}:${g.itemSkeletonHtml.length}`);
    const itemNames = g.items[0]?.map((v) => `${v.kind}:${v.name}`).join('|') || '';
    parts.push(itemNames);
  }
  return parts.join('#');
}

/** Human component name from a signature like "section.hero-cta". */
export function componentNameFromSig(sig, fallback = 'Section') {
  const words = sig
    .toLowerCase()
    .split(/[.\s_-]+/)
    .filter((w) => w && w !== 'section' && w !== 'div' && w !== 'header' && w !== 'footer' && w !== 'main' && w !== 'container' && w !== 'wrapper');
  let name = pascal(words);
  if (!name) name = pascal((sig.split(/[.\s_-]+/) || []).map((w) => w.replace(/[^a-zA-Z0-9]/g, '')));
  return name || fallback;
}

function uniqueName(base, used) {
  let name = base;
  let n = 2;
  while (used.has(name.toLowerCase())) name = `${base}${n++}`;
  used.add(name.toLowerCase());
  return name;
}

/**
 * Group captured blocks into reusable components.
 * blocks input: [{ page, role, sig, skeletonHtml, slots, groups }]
 * Returns { components, sections } where sections maps page index -> ordered
 * [{ component, props }].
 */
export function planComponents(blocks) {
  const used = new Set();
  const groupsByKey = new Map();
  const layout = { header: null, footer: null };

  for (const block of blocks) {
    if (block.role === 'header' && !layout.header) layout.header = block;
    if (block.role === 'footer' && !layout.footer) layout.footer = block;
    const key = `${block.sig}::${shapeKey(block)}`;
    if (!groupsByKey.has(key)) groupsByKey.set(key, []);
    groupsByKey.get(key).push(block);
  }

  const components = [];
  const byKey = new Map();
  for (const [key, instances] of groupsByKey) {
    const first = instances[0];
    const kind = first.role === 'header' ? 'header' : first.role === 'footer' ? 'footer' : 'section';
    let base = componentNameFromSig(first.sig, 'Section');
    if (kind !== 'section') base = kind === 'header' ? 'Header' : 'Footer';
    const name = uniqueName(/^[A-Za-z_$][\w$]*$/.test(base) ? base : `Section${base.replace(/[^A-Za-z0-9]/g, "")}`, used);
    const groupsById = new Map();
    first.groups.forEach((g) => {
      const id = String(Number(g.id.replace(/\D/g, '')));
      groupsById.set(id, { ...g, propName: `items${id}` });
    });

    // slot variability across all instances
    const varying = new Map();
    for (const slot of first.slots) {
      const values = new Set(instances.map((b) => b.slots.find((s) => s.name === slot.name)?.value ?? ''));
      varying.set(slot.name, values.size > 1 || values.has(''));
    }

    // bake constants into the representative skeleton
    let baked = first.skeletonHtml;
    for (const slot of first.slots) {
      if (varying.get(slot.name)) continue;
      const value = instances[0].slots.find((s) => s.name === slot.name)?.value ?? '';
      baked = baked.split(`{{t:${slot.name}}}`).join(escapeLiteral(value));
      baked = baked.split(`{{a:${slot.name}}}`).join(escapeLiteral(value));
    }

    const props = [];
    for (const slot of first.slots) {
      if (varying.get(slot.name)) props.push({ name: slot.name, type: 'string' });
    }
    for (const id of groupsById.keys()) {
      props.push({ name: `items${id}`, type: 'items' });
    }

    components.push({
      name,
      sig: first.sig,
      kind,
      skeletonHtml: baked,
      groups: [...groupsById.entries()].map(([id, g]) => ({
        id,
        propName: `items${id}`,
        itemSkeletonHtml: g.itemSkeletonHtml,
        itemNames: g.items[0]?.map((v) => v.name) || []
      })),
      props,
      instances: instances.length
    });
    byKey.set(key, name);
  }

  const propsFor = (block, component) => {
    const props = {};
    for (const p of component.props) {
      if (p.type === 'items') {
        const n = String(p.name.replace('items', ''));
        const g = block.groups.find((bg) => bg.id.replace(/\D/g, '') === n);
        props[p.name] = (g?.items || []).map((vals) => Object.fromEntries(vals.map((v) => [v.name, v.value])));
      } else {
        props[p.name] = block.slots.find((s) => s.name === p.name)?.value ?? '';
      }
    }
    return props;
  };

  const sectionsByPage = new Map();
  for (const block of blocks) {
    if (block.role !== 'section') continue;
    const key = `${block.sig}::${shapeKey(block)}`;
    const name = byKey.get(key);
    if (!name) continue;
    const component = components.find((c) => c.name === name);
    const section = { component: name, props: propsFor(block, component) };
    if (!sectionsByPage.has(block.pageId)) sectionsByPage.set(block.pageId, []);
    sectionsByPage.get(block.pageId).push(section);
  }

  const siteProps = {};
  for (const [kind, block] of [['header', layout.header], ['footer', layout.footer]]) {
    if (!block) continue;
    const key = `${block.sig}::${shapeKey(block)}`;
    const name = byKey.get(key);
    const component = components.find((c) => c.name === name);
    siteProps[kind] = component ? { component: name, props: propsFor(block, component) } : null;
  }

  return { components, sectionsByPage, layout, siteProps };
}

function escapeLiteral(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\{/g, '&#123;').replace(/\}/g, '&#125;');
}
