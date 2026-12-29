import test from 'node:test';
import assert from 'node:assert/strict';
import { shapeKey, planComponents } from '../src/plan.js';
import { skeletonToJsx } from '../src/components.js';
import { textSimilarity, normalizeText, stripHtml } from '../src/verify.js';

function block(pageId, sig, slots, groups = [], role = 'section') {
  return { pageId, role, sig, skeletonHtml: '', slots, groups };
}

const slots = (pairs) => pairs.map(([name, kind, value]) => ({ name, kind, value }));

test('shapeKey separates blocks with different slot shapes', () => {
  const a = block('p1', 'section.hero', slots([['text0', 'text', 'a']]));
  const b = block('p2', 'section.hero', slots([['text0', 'text', 'b']]));
  const c = block('p3', 'section.hero', slots([['text0', 'text', 'b'], ['text1', 'text', 'c']]));
  assert.equal(shapeKey(a), shapeKey(b));
  assert.notEqual(shapeKey(a), shapeKey(c));
});

test('planComponents groups repeated sections and computes varying props', () => {
  const blocks = [
    block('p1', 'header.site-header', slots([['text0', 'text', 'Home'], ['link0', 'link', 'https://example.com/']]), [], 'header'),
    block('p1', 'section.hero', slots([['heading0', 'text', 'Welcome'], ['text1', 'text', 'Page one text']])),
    block('p2', 'section.hero', slots([['heading0', 'text', 'Welcome'], ['text1', 'text', 'Page two text']]))
  ];
  const plan = planComponents(blocks);
  const hero = plan.components.find((c) => c.sig === 'section.hero');
  assert.ok(hero, 'hero component planned');
  assert.deepEqual(hero.props.map((p) => p.name), ['text1']); // heading0 is constant -> baked
  assert.ok(plan.components.some((c) => c.kind === 'header'));
  // page 1 sections use the shared component
  assert.deepEqual(plan.sectionsByPage.get('p1').map((s) => s.component), [hero.name]);
  assert.deepEqual(plan.sectionsByPage.get('p1')[0].props, { text1: 'Page one text' });
  assert.deepEqual(plan.siteProps.header.component, 'Header');
});

test('planComponents emits array props for item groups', () => {
  const items = (t) => [{ name: 'text0', kind: 'text', value: t }];
  const make = (pageId, texts) => block(pageId, 'section.cards', [], [{
    id: 'g0',
    items: texts.map(items),
    itemSkeletonHtml: '<div class="card">{{t:item.text0}}</div>',
    sig: 'div.card'
  }]);
  const plan = planComponents([make('p1', ['a', 'b', 'c']), make('p2', ['d', 'e', 'f'])]);
  const cards = plan.components.find((c) => c.sig === 'section.cards');
  assert.deepEqual(cards.props.map((p) => p.name), ['items0']);
  const p1 = plan.sectionsByPage.get('p1')[0];
  assert.deepEqual(p1.props.items0.map((i) => i.text0), ['a', 'b', 'c']);
});

test('skeletonToJsx converts tokens, attrs and groups to valid JSX', () => {
  const jsx = skeletonToJsx(
    '<section class="hero"><h2>{{t:heading0}}</h2><p>{{t:text0}}</p><img src="{{a:asset0}}" alt="{{t:text1}}"><a href="{{a:link0}}">read</a><!--sitemirror-group:0--></section>',
    new Map([['0', { itemSkeletonHtml: '<div class="card">{{t:item.text0}}</div>', propName: 'items0', itemNames:['text0'] }]]), new Set(['heading0','text0','asset0','text1','link0','items0'])
  );
  assert.ok(jsx.includes('className="hero"'));
  assert.ok(jsx.includes('<h2>{heading0}</h2>'));
  assert.ok(jsx.includes('src={asset0}'));
  assert.ok(jsx.includes('href={link0}'));
  assert.ok(jsx.includes('(items0 ?? []).map'));
  assert.ok(jsx.includes('{item.text0}'));
  assert.ok(jsx.includes('<img src={asset0} alt={text1} />'));
});

test('text similarity and html stripping', () => {
  assert.equal(textSimilarity('the quick brown fox', 'the quick brown fox'), 1);
  assert.ok(textSimilarity('one two three four five six', 'one two three four') > 0.4);
  assert.ok(textSimilarity('alpha', 'completely different words here') < 0.3);
  assert.equal(normalizeText('  A   B\tC '), 'a b c');
  assert.equal(stripHtml('<p>Hello &amp; <b>world</b></p>'), 'hello & world');
});

test('generated JSX cannot execute untrusted token expressions or active elements', () => {
  const jsx = skeletonToJsx('<p title="{{a:process.env.SECRET}}" onclick="doBad()">{{t:process.env.SECRET}} {{t:text0}}</p>', new Map(), new Set(['text0','process.env.SECRET']));
  assert.doesNotMatch(jsx,/\{process\.env\.SECRET\}/);
  assert.doesNotMatch(jsx,/onclick/);
  assert.match(jsx,/\{text0\}/);
  assert.throws(()=>skeletonToJsx('<script src="bad.js"></script>'),/Active HTML/);
  const groups = new Map([['0',{propName:'items0',itemNames:[],itemSkeletonHtml:'<!--sitemirror-group:0-->'}]]);
  assert.throws(()=>skeletonToJsx('<!--sitemirror-group:0-->',groups,new Set(['items0'])),/recursive/);
});

test('literal content containing token syntax remains literal after component planning', () => {
  const blockData = {pageId:'/',role:'section',sig:'section',skeletonHtml:'<p>{{t:text0}}</p>',slots:[{name:'text0',kind:'text',value:'{{t:process.env.SECRET}}'}],groups:[]};
  const component=planComponents([blockData]).components[0];
  const jsx=skeletonToJsx(component.skeletonHtml);
  assert.doesNotMatch(jsx,/\{process\.env\.SECRET\}/);
  assert.match(jsx,/&#123;&#123;t:process.env.SECRET&#125;&#125;/);
});
