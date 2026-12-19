import { describe, expect, it, vi } from 'vitest';
import { fromJSONSchema } from 'zod';
import { createNavigationTools, NAVIGATION_CAPABILITIES, PAGE_CAPABILITIES, type NavigationPorts } from '../index.js';

const pages = [
  { id: 'records', label: 'Records', section: 'Workspace', description: 'Browse records' },
  { id: 'settings', label: 'Settings', section: 'Account', description: 'Manage preferences' },
];
const context = {
  route: '/records', tab: 'active', openRecord: { id: 'r1' }, selection: ['r1'],
  visibleItems: [{ id: 'r1', position: 0 }],
};

function fixture(options: Partial<NavigationPorts> = {}) {
  const ports = {
    listPages: vi.fn(options.listPages ?? (() => pages)),
    openPage: vi.fn(options.openPage ?? (() => ({ ok: true } as const))),
    readContext: vi.fn(options.readContext ?? (() => context)),
    ...(options.acknowledgeSelection ? { acknowledgeSelection: options.acknowledgeSelection } : {}),
  };
  return { ports, ...createNavigationTools({ ports }) };
}

describe('built-in frontend capability examples', () => {
  it.each([...PAGE_CAPABILITIES, ...NAVIGATION_CAPABILITIES])('publishes a schema-valid example for $id', capability => {
    expect(capability).toHaveProperty('inputExample');
    expect(fromJSONSchema(capability.inputSchema as Parameters<typeof fromJSONSchema>[0]).safeParse(capability.inputExample).success).toBe(true);
  });
});

describe('createNavigationTools', () => {
  it('publishes only opt-in session verbs and classifies opening as an unconfirmed view change', () => {
    const { capabilities, capabilityIds } = fixture();
    expect(capabilities).toBe(NAVIGATION_CAPABILITIES);
    expect(capabilityIds).toEqual(['navigation.list', 'navigation.open', 'page.context']);
    expect(PAGE_CAPABILITIES.some(({ id }) => capabilityIds.includes(id))).toBe(false);
    expect(capabilities.map(({ risk, surface, requiresConfirmation }) => [risk, surface, requiresConfirmation]))
      .toEqual([['read', 'session', false], ['write', 'session', false], ['read', 'session', false]]);
  });

  it('lists host pages and reads current context without opening a page', async () => {
    const { execute, ports } = fixture();
    await expect(execute({ capabilityId: 'navigation.list', input: {} })).resolves.toEqual(pages);
    await expect(execute({ capabilityId: 'page.context', input: {} })).resolves.toEqual(context);
    expect(ports.listPages).toHaveBeenCalledExactlyOnceWith();
    expect(ports.readContext).toHaveBeenCalledExactlyOnceWith();
    expect(ports.openPage).not.toHaveBeenCalled();
  });

  it('projects only published page and context fields', async () => {
    const { execute } = fixture({
      listPages: () => pages.map(page => ({ ...page, internal: true })),
      readContext: () => ({ ...context, internal: true, visibleItems: [{ ...context.visibleItems[0]!, internal: true }] }),
    });
    await expect(execute({ capabilityId: 'navigation.list', input: {} })).resolves.toEqual(pages);
    await expect(execute({ capabilityId: 'page.context', input: {} })).resolves.toEqual(context);
  });

  it('passes the page, item and tab to one host open and returns the opened target', async () => {
    const { execute, ports } = fixture();
    const signal = new AbortController().signal;
    const input = { page: 'records', item: 'r1', tab: 'active' };
    await expect(execute({ capabilityId: 'navigation.open', input }, { signal }))
      .resolves.toEqual({ ok: true, ...input, selection: 'unsupported' });
    expect(ports.openPage).toHaveBeenCalledExactlyOnceWith(input, { signal });
  });

  it.each(['confirmed', 'unconfirmed', 'unsupported'] as const)('returns %s for the rendered entity without opening twice', async selection => {
    let rendered = false;
    const input = { page: 'records', item: 'alias' };
    const acknowledgeSelection = vi.fn(() => {
      expect(rendered).toBe(true);
      return selection;
    });
    const { execute, ports } = fixture({
      openPage: async () => { await Promise.resolve(); rendered = true; return { ok: true, entityId: 'r1' }; },
      acknowledgeSelection,
    });
    await expect(execute({ capabilityId: 'navigation.open', input }))
      .resolves.toEqual({ ok: true, ...input, selection });
    expect(ports.openPage).toHaveBeenCalledExactlyOnceWith(input, {});
    expect(acknowledgeSelection).toHaveBeenCalledExactlyOnceWith({ page: 'records', entityId: 'r1' });
  });

  it('reuses an acknowledgement from the page driver without observing twice', async () => {
    const acknowledgeSelection = vi.fn(() => 'confirmed' as const);
    const { execute } = fixture({
      openPage: () => ({ ok: true, selection: 'unconfirmed' }), acknowledgeSelection,
    });
    await expect(execute({ capabilityId: 'navigation.open', input: { page: 'records', item: 'r1' } }))
      .resolves.toEqual({ ok: true, page: 'records', item: 'r1', selection: 'unconfirmed' });
    expect(acknowledgeSelection).not.toHaveBeenCalled();
  });

  it('opens a listed page without inventing an item or tab', async () => {
    const { execute, ports } = fixture();
    await expect(execute({ capabilityId: 'navigation.open', input: { page: 'settings' } }))
      .resolves.toEqual({ ok: true, page: 'settings' });
    expect(ports.openPage).toHaveBeenCalledExactlyOnceWith({ page: 'settings' }, {});
  });

  it('refuses an unknown page with the current page ids before calling the host open port', async () => {
    const { execute, ports } = fixture();
    await expect(execute({ capabilityId: 'navigation.open', input: { page: 'missing' } })).resolves.toEqual({
      ok: false, error: { code: 'unknown_page', reason: 'That page is not available.', validIds: ['records', 'settings'] },
    });
    expect(ports.openPage).not.toHaveBeenCalled();
  });

  it.each([
    [{ item: 'missing' }, 'unknown_item', 'That item is not available on this page.', ['r1']],
    [{ tab: 'missing' }, 'invalid_tab', 'That tab is not available on this page.', ['active', 'archived']],
  ] as const)('returns a typed host refusal for %j', async (target, code, reason, validIds) => {
    const { execute } = fixture({ openPage: async () => ({ ok: false, code, validIds }) });
    await expect(execute({ capabilityId: 'navigation.open', input: { page: 'records', ...target } }))
      .resolves.toEqual({ ok: false, error: { code, reason, validIds } });
  });

  it.each([
    ['navigation.open', { tab: 'active' }, /"page" is required/],
    ['navigation.open', { page: 'records', tab: 7 }, /"tab" must be a string/],
    ['navigation.list', { extra: true }, /unknown argument/],
    ['page.context', { extra: true }, /unknown argument/],
    ['navigation.close', {}, /not a navigation capability/],
  ] as const)('rejects malformed or unknown calls to %s before reading or moving the view', async (capabilityId, input, error) => {
    const { execute, ports } = fixture();
    await expect(execute({ capabilityId, input })).rejects.toThrow(error);
    expect(ports.listPages).not.toHaveBeenCalled();
    expect(ports.openPage).not.toHaveBeenCalled();
    expect(ports.readContext).not.toHaveBeenCalled();
  });

  it.each([[null], [[]], ['']] as const)('refuses non-object context arguments %j before reading the view', async input => {
    const { execute, ports } = fixture();
    await expect(execute({ capabilityId: 'page.context', input: input as unknown as Record<string, unknown> }))
      .rejects.toThrow('Pass an object containing the navigation tool arguments.');
    expect(ports.readContext).not.toHaveBeenCalled();
  });

  it('does not open a page when cancellation arrives during async page discovery', async () => {
    const controller = new AbortController();
    const { execute, ports } = fixture({ listPages: async () => { controller.abort(); return pages; } });
    await expect(execute({ capabilityId: 'navigation.open', input: { page: 'records' } }, { signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(ports.openPage).not.toHaveBeenCalled();
  });
});
