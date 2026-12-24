/** Moved code keeps its debt and no more: each ratchet accepts the move at the same value and still
 * fails a higher value or a further entry. */
import { describe, expect, it } from 'vitest';
import { debtGrowth as kyselyGrowth } from '../check-kysely-isolation.js';
import { checkBaseDebt } from '../check-size.mjs';
import { debtGrowth as injectionGrowth } from '../lib/injection-debt.js';

const OLD = 'packages/diagnostics/src';
const NEW = 'packages/observability/src';

describe('size debt', () => {
  const file = 'web-evidence/page-structure-script.ts';
  const entry = (dir, extra = {}) => ({
    file: `${dir}/${file}`, function: 'collectPageStructure', line: 56, rule: 'max-lines-per-function', value: 275, ...extra,
  });

  it('allows the moved entry and fails growth or a further one', () => {
    expect(() => checkBaseDebt([entry(OLD)], [entry(NEW)])).not.toThrow();
    expect(() => checkBaseDebt([entry(OLD)], [entry(NEW, { value: 276 })])).toThrow(/may only shrink/);
    expect(() => checkBaseDebt([entry(OLD)], [entry(NEW), entry(NEW, { function: 'other' })])).toThrow(/may only shrink/);
  });
});

describe('query-builder debt', () => {
  const file = 'tool-audit/repo.ts';

  it('allows the moved count and fails growth or a further file', () => {
    const base = { [`${OLD}/${file}`]: 1 };
    expect(kyselyGrowth({ base, debt: { [`${NEW}/${file}`]: 1 } })).toEqual([]);
    expect(kyselyGrowth({ base, debt: { [`${NEW}/${file}`]: 2 } })).toHaveLength(1);
    expect(kyselyGrowth({ base, debt: { [`${NEW}/${file}`]: 1, [`${NEW}/tool-audit/other.ts`]: 1 } })).toHaveLength(1);
  });
});

describe('injection debt', () => {
  const entry = (spec, extra = {}) => ({
    rule: 'L5-injected-edge', file: 'packages/chat/package.json', spec, kind: 'manifest-dependencies', count: 1, lane: 'T', ...extra,
  });
  const base = [entry('@jini-ai/diagnostics')];

  it('allows the renamed import and fails growth or the new name in another file', () => {
    const moved = entry('@jini-ai/observability');
    expect(injectionGrowth({ base, debt: [moved] })).toEqual([]);
    expect(injectionGrowth({ base, debt: [{ ...moved, count: 2 }] })).toHaveLength(1);
    expect(injectionGrowth({ base, debt: [moved, { ...moved, file: 'packages/daemon/package.json' }] })).toHaveLength(1);
  });
});
