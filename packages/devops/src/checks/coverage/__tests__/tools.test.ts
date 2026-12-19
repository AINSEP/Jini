import { describe, expect, it } from 'vitest';
import { checkToolCoverage } from '../index.js';

const enabled = (name: string) => ({ name, available: true });
const disabled = (name: string) => ({ name, available: false });

describe('checkToolCoverage', () => {
  it('allows baseline shrink and reports capability gaps in input order without failing for them', () => {
    expect(checkToolCoverage({
      catalog: [enabled('write'), disabled('delete'), enabled('read')],
      tested: new Set(['read']),
      allowlist: { write: 'Add write assertions' },
      base: { read: 'Previously missing', write: 'Add write assertions' },
      capabilities: [
        { surface: 'tools', action: 'remove', tools: ['delete'] },
        { surface: 'settings', action: 'load', tools: ['read', 'delete'] },
        { surface: 'settings', action: 'export', tools: ['unknown'] },
      ],
    })).toEqual({
      covered: ['read'], missing: ['write'], grandfathered: ['write'], unavailable: ['delete'],
      gaps: [{ surface: 'tools', action: 'remove' }, { surface: 'settings', action: 'export' }], failures: [],
    });
  });

  it('reports growing, blank and stale exceptions, unexcused misses and unrelated evidence deterministically', () => {
    const catalog = [
      enabled('z-fresh'), enabled('m-empty'), disabled('z-disabled'), enabled('b-covered'),
      enabled('y-covered'), enabled('a-missing'), disabled('a-disabled'),
    ];
    const checked = checkToolCoverage({
      catalog,
      tested: new Set(['z-disabled', 'y-covered', 'outsider', 'b-covered']),
      allowlist: { 'z-fresh': 'todo', 'm-empty': '  ', 'z-disabled': 'todo', 'b-covered': 'todo', removed: 'todo' },
      base: { 'z-disabled': 'todo', 'b-covered': 'todo', removed: 'todo', 'm-empty': 'todo' },
      capabilities: [],
    });
    expect(checked).toEqual({
      covered: ['b-covered', 'y-covered'], missing: ['a-missing', 'm-empty', 'z-fresh'],
      grandfathered: ['m-empty', 'z-fresh'], unavailable: ['a-disabled', 'z-disabled'], gaps: [],
      failures: [
        'Allowlist grew: z-fresh',
        'Evidence names a non-executable tool: outsider',
        'Evidence names a non-executable tool: z-disabled',
        'Exception needs a todo: m-empty',
        'Remove stale exception: b-covered',
        'Remove stale exception: removed',
        'Remove stale exception: z-disabled',
        'Uncovered tool: a-missing',
      ],
    });
  });

  it('uses own exceptions and base entries for prototype-like tool names', () => {
    const input = { catalog: [enabled('constructor'), enabled('__proto__')], tested: new Set<string>(), capabilities: [] };
    const ownException = { ['__proto__']: 'Add test' };
    expect(checkToolCoverage({ ...input, allowlist: {}, base: {} }).failures).toEqual([
      'Uncovered tool: __proto__', 'Uncovered tool: constructor',
    ]);
    expect(checkToolCoverage({ ...input, allowlist: ownException, base: {} }).failures).toEqual([
      'Allowlist grew: __proto__', 'Uncovered tool: constructor',
    ]);
    expect(checkToolCoverage({ ...input, allowlist: ownException, base: ownException }).grandfathered).toEqual(['__proto__']);
  });

  it.each([
    { catalog: [], message: 'Tool catalog must not be empty.' },
    { catalog: [enabled(' ')], message: 'Invalid tool catalog row.' },
    { catalog: [{ name: 'truthy', available: 1 }], message: 'Invalid tool catalog row.' },
    { catalog: [enabled('duplicate'), disabled('duplicate')], message: 'Duplicate tool catalog name.' },
    { catalog: [disabled('offline')], message: 'Tool catalog must contain an executable tool.' },
  ])('rejects an invalid roster ($message)', ({ catalog, message }) => {
    expect(() => checkToolCoverage({
      catalog: catalog as Parameters<typeof checkToolCoverage>[0]['catalog'],
      tested: new Set(),
      allowlist: {},
      base: {},
      capabilities: [],
    })).toThrow(message);
  });
});
