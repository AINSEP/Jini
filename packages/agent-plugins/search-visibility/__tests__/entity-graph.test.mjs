import assert from 'node:assert/strict';
import test from 'node:test';
import tool from '../entity-graph.mjs';

const entity = { id: 'brand', kind: 'brand', name: 'Example', canonicalUrl: 'https://example.com' };
const validate = (entities, relationships = []) => tool.invoke({input:{graph:{version:1, entities, relationships}}});

test('normalizes canonical URLs and preserves directed references', () => {
  const feature = { ...entity, id: 'feature', kind: 'feature', canonicalUrl: 'https://example.com/docs#search' };
  const edge = {from:'brand', kind:'includes', to:'feature'};
  assert.deepEqual(validate([entity, feature], [edge]), {
    version:1, entities:[{...entity, canonicalUrl:'https://example.com/'}, feature], relationships:[edge],
  });
});

test('rejects ambiguous IDs, dangling or duplicate edges, and unsafe URLs', () => {
  const edge = {from:'brand', kind:'relates_to', to:'brand'};
  assert.throws(() => validate([entity, entity]), /Duplicate entity/);
  assert.throws(() => validate([entity], [{...edge, to:'missing'}]), /Unknown entity ID: missing/);
  assert.throws(() => validate([entity], [edge, edge]), /Duplicate relationship/);
  assert.throws(() => validate([{...entity, canonicalUrl:'https://user@example.com'}]), /without credentials/);
});
