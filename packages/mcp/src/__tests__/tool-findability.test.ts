import { describe, expect, it, vi } from 'vitest';
import { checkToolFindability } from '../testing.js';

describe('checkToolFindability', () => {
  it('separates missing cases, rank-six misses and foreign hits while accepting an alternate phrase', async () => {
    const ranked = ['visible-a', 'hidden-z', 'visible-b', 'visible-c', 'report', 'rank-six', 'hidden-a'];
    const search = vi.fn(({ query }: { query: string }) => (
      query === 'unhelpful phrase' ? ['hidden-z'] : ranked
    ).map(id => ({ id })));
    const reportCase = { phrase: 'show the report', expectedId: 'report' };
    const cases = [
      { phrase: 'unhelpful phrase', expectedId: 'report' },
      reportCase,
      { ...reportCase },
      { phrase: 'sixth result', expectedId: 'rank-six' },
    ];
    await expect(checkToolFindability({
      visibleIds: ['rank-six', 'visible-c', 'report', 'visible-b', 'visible-a'],
      cases,
      search,
    })).resolves.toEqual({
      missingCases: ['visible-a', 'visible-b', 'visible-c'],
      unreachable: ['rank-six'],
      unexpectedIds: ['hidden-a', 'hidden-z'],
    });
    expect(search.mock.calls).toEqual([
      [{ query: 'unhelpful phrase' }, { limit: 5 }],
      [{ query: 'show the report' }, { limit: 5 }],
      [{ query: 'sixth result' }, { limit: 5 }],
    ]);
  });

  it('keeps separate expectations for the same phrase', async () => {
    const search = vi.fn(() => [{ id: 'read' }, { id: 'list' }]);
    await expect(checkToolFindability({
      visibleIds: ['list', 'read'],
      cases: [{ phrase: 'records', expectedId: 'read' }, { phrase: 'records', expectedId: 'list' }],
      search,
    })).resolves.toEqual({ missingCases: [], unreachable: [], unexpectedIds: [] });
    expect(search).toHaveBeenCalledTimes(2);
  });

  it('reports every visible ID as missing when no cases were authored', async () => {
    const search = vi.fn();
    await expect(checkToolFindability({ visibleIds: ['read', 'list'], cases: [], search })).resolves.toEqual({
      missingCases: ['list', 'read'], unreachable: [], unexpectedIds: [],
    });
    expect(search).not.toHaveBeenCalled();
  });

  it.each([
    { ids: [], phrase: 'read', expectedId: 'read', message: 'roster must not be empty' },
    { ids: ['read', 'read'], phrase: 'read', expectedId: 'read', message: 'IDs must be unique' },
    { ids: [' '], phrase: 'read', expectedId: ' ', message: 'IDs must be nonblank' },
    { ids: ['read'], phrase: '\t ', expectedId: 'read', message: 'phrases must be nonblank' },
    { ids: ['read'], phrase: 'read', expectedId: 'hidden', message: 'must be in the visible roster' },
  ])('rejects an invalid fixture ($message) before searching', async ({ ids, phrase, expectedId, message }) => {
    const search = vi.fn();
    await expect(checkToolFindability({ visibleIds: ids, cases: [{ phrase, expectedId }], search })).rejects.toThrow(message);
    expect(search).not.toHaveBeenCalled();
  });

  it('preserves transport failures', async () => {
    const failure = new Error('transport offline');
    await expect(checkToolFindability({
      visibleIds: ['read'],
      cases: [{ phrase: 'read a record', expectedId: 'read' }],
      search: () => Promise.reject(failure),
    })).rejects.toBe(failure);
  });
});
