import test from 'node:test';
import assert from 'node:assert/strict';
import { assertDomBudget, sanitizeElement, pageExtractSource } from '../src/extract.js';

function element(tagName, attrs={}, children=[]) {
  const node={tagName,attributes:Object.entries(attrs).map(([name,value])=>({name,value})),children,childNodes:children,
    removeAttribute(name){this.attributes=this.attributes.filter(attr=>attr.name!==name)}};
  for(const child of children) child.remove=()=>children.splice(children.indexOf(child),1);
  return node;
}
test('DOM bounds reject excess nodes, depth and text before cloning',()=>{
  assert.throws(()=>assertDomBudget(element('main',{},[element('a'),element('b')]),{maxNodes:2}),/node budget/);
  assert.throws(()=>assertDomBudget(element('main',{},[element('a',{},[element('b')])]),{maxDepth:1}),/depth budget/);
  assert.throws(()=>assertDomBudget(element('main',{title:'123456789'}),{maxChars:8}),/character budget/);
  assert.doesNotThrow(()=>assertDomBudget(element('main',{},[element('p')])));
});
test('blocked active root and nested elements and attributes are removed',()=>{
  assert.equal(sanitizeElement(element('SCRIPT')),false);
  assert.equal(sanitizeElement(element('IFRAME')),false);
  const a=element('a',{href:'java\nscr\ript:alert(1)',onclick:'x',ping:'/track',class:'keep'});
  const root=element('section',{},[element('script'),element('iframe'),element('form'),element('object'),a]);
  assert.equal(sanitizeElement(root),true);
  assert.deepEqual(root.children,[a]);
  assert.deepEqual(a.attributes,[{name:'class',value:'keep'}]);
  assert.doesNotThrow(()=>new Function(pageExtractSource()));
});
