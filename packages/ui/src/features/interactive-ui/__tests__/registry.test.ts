import { describe, expect, it } from 'vitest';
import { z } from 'zod/v3';
import { InteractiveUiRegistry, type InteractiveComponentEntry } from '../registry.js';

function entry(id: string, capabilities: string[]): InteractiveComponentEntry {
  return {
    id,
    provider: 'test',
    capabilities,
    propsSchema: z.object({}),
    Component: () => null,
  };
}

describe('InteractiveUiRegistry', () => {
  it('resolves by id', () => {
    const registry = new InteractiveUiRegistry({ entries: [entry('a', ['table'])] });
    expect(registry.resolveById({ id: 'a' })?.id).toBe('a');
  });

  it('returns null for an unknown id', () => {
    const registry = new InteractiveUiRegistry({ entries: [] });
    expect(registry.resolveById({ id: 'missing' })).toBeNull();
  });

  it('resolves by capability in registration order (fallback chain)', () => {
    const registry = new InteractiveUiRegistry({ entries: [entry('preferred', ['table']), entry('fallback', ['table'])] });
    expect(registry.resolveByCapability({ capability: 'table' }).map((item) => item.id)).toEqual(['preferred', 'fallback']);
  });

  it('returns an empty list for an unmatched capability', () => {
    const registry = new InteractiveUiRegistry({ entries: [entry('a', ['table'])] });
    expect(registry.resolveByCapability({ capability: 'chart' })).toEqual([]);
  });

  it('list returns every registered entry', () => {
    const registry = new InteractiveUiRegistry({ entries: [entry('a', ['table']), entry('b', ['form'])] });
    expect(registry.list().map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('register appends a new entry without mutating the original registry', () => {
    const original = new InteractiveUiRegistry({ entries: [entry('a', ['table'])] });
    const updated = original.register({ entry: entry('b', ['form']) });
    expect(original.list().map((item) => item.id)).toEqual(['a']);
    expect(updated.list().map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('refuses duplicate ids on construction and registration without changing the original', () => {
    const table = entry('a', ['table']);
    const form = entry('a', ['form']);
    const original = new InteractiveUiRegistry({ entries: [table] });
    expect(() => new InteractiveUiRegistry({ entries: [table, form] })).toThrow('Duplicate interactive component id: a');
    expect(() => original.register({ entry: form })).toThrow('Duplicate interactive component id: a');
    expect(original.resolveById({ id: 'a' })).toBe(table);
  });

  it('register replaces an existing entry only when explicitly requested', () => {
    const original = new InteractiveUiRegistry({ entries: [entry('a', ['table'])] });
    const updated = original.register({ entry: entry('a', ['form']) }, { replace: true });
    expect(updated.list()).toHaveLength(1);
    expect(updated.resolveByCapability({ capability: 'form' })).toHaveLength(1);
    expect(updated.resolveByCapability({ capability: 'table' })).toHaveLength(0);
  });
});

it('retains every chart wire id with a neutral host and core table fallback', async () => {
  const { DEFAULT_INTERACTIVE_UI_REGISTRY } = await import('../index.js');
  for (const kind of ['bar', 'line', 'pie']) {
    const chart = DEFAULT_INTERACTIVE_UI_REGISTRY.resolveById({ id: `recharts.${kind}-chart` })!;
    expect(chart.provider).toBe('core.table');
    expect(chart.capabilities).toContain(`${kind}-chart`);
    expect(typeof chart.Component).toBe('function');
  }
});

it('renders a saved chart.spec in a host with no provider snapshot (core table, not unknown)', async () => {
  const { DEFAULT_INTERACTIVE_UI_REGISTRY } = await import('../index.js');
  const spec = DEFAULT_INTERACTIVE_UI_REGISTRY.resolveById({ id: 'chart.spec' })!;
  expect(spec.provider).toBe('core.table');
  expect(spec.capabilities).toEqual(['chart', 'chart-spec']);
  expect(typeof spec.Component).toBe('function');
});
