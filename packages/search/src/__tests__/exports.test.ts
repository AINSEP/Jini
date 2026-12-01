import { expect, test } from 'vitest';
import * as search from '../index.js';
import * as testkit from '../testkit/index.js';

test('the root entry exposes the registry next to the contract', () => {
  expect(typeof search.createSearchProviderRegistry).toBe('function');
  expect(typeof search.validateSearchProvider).toBe('function');
  expect(search.SEARCH_CONTRACT).toBe('search');
});

test('the testkit entry exposes the kit, the reference provider and the fakes', () => {
  expect(Object.keys(testkit).sort()).toEqual([
    'SearchConformanceError', 'check', 'createFakeHttpClient', 'createInMemorySearchProvider', 'createInMemorySearchState',
    'createPredicateAccessPort', 'createStaticAccessPort', 'createUnavailableHttpClient', 'runSearchProviderConformance',
  ]);
  expect(() => testkit.check(false, 'boom')).toThrow(new testkit.SearchConformanceError('boom'));
  expect(new testkit.SearchConformanceError('x').message).toBe('search conformance: x');
});
