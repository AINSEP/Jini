import { describe, expect, it, vi } from 'vitest';
import { commandSnapshots } from '../command-surface-snapshot.js';

const schema = (input: unknown) => input;
const report = () => {};
const alpha = { id: 'alpha', description: 'Alpha', input: { type: 'object', properties: {}, additionalProperties: false } };

describe('commandSnapshots revision identity', () => {
  it('publishes the live revision and never re-lists an unchanged one', () => {
    const state = { revision: 1 };
    const list = vi.fn(() => [alpha]);
    const read = commandSnapshots({ source: { revision: () => state.revision, list }, schema, report, reservedId: 'read_tool_result' });
    const first = read();
    expect(first.revision).toBe(1);
    expect(read()).toBe(first);
    expect(list).toHaveBeenCalledTimes(1);
    state.revision = 2;
    expect(read().revision).toBe(2);
    expect(list).toHaveBeenCalledTimes(2);

    list.mockReturnValueOnce([alpha, alpha]);
    state.revision = 3;
    expect(read().revision).toBe(2);
    expect(read().unavailable).toEqual([{ id: 'alpha', source: 'local', reason: 'Duplicate command alpha. Keeping the last good commands.' }]);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('gives a static command list one fixed snapshot identity', () => {
    const read = commandSnapshots({ source: [alpha], schema, report, reservedId: 'read_tool_result' });
    expect(read()).toBe(read());
    expect(read().revision).toBe(0);
  });

  it('ranks static and live snapshots through an injected search engine', () => {
    const beta = { ...alpha, id: 'beta', description: 'Alpha beta' };
    const engine = {
      name: 'reverse',
      build: ({ documents }: { documents: readonly { id: number }[] }) => ({
        size: documents.length,
        search: () => documents.map(({ id }) => ({ id, score: id + 1, matchedTerms: ['alpha'] })),
      }),
    };
    const fixed = commandSnapshots({ source: [alpha, beta], schema, report, reservedId: 'read_tool_result' }, { engine });
    const live = commandSnapshots({ source: { revision: () => 1, list: () => [alpha, beta] }, schema, report, reservedId: 'read_tool_result' }, { engine });
    for (const read of [fixed, live]) {
      expect(read().index.search({ query: 'alpha' }).map(hit => [hit.id, hit.score])).toEqual([['beta', 2], ['alpha', 1]]);
    }
  });
});
