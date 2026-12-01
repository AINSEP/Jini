import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { McpUiHost, useChatSurfaces, ChatSurfacesProvider } from '../surfaces.js';
import { fakeChatSurfaces, renderWithChatSurfaces } from './fake-chat-surfaces.js';
import { z } from 'zod/v3';
import type { Catalog, ComponentSpec, FunctionSpec } from '@jini-ai/protocol/a2ui';

function Probe() {
  useChatSurfaces();
  return null;
}

describe('ChatSurfacesProvider', () => {
  it('throws a pointed message when no provider is mounted', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Probe />)).toThrow(/ChatSurfacesProvider surfaces=/);
    spy.mockRestore();
  });

  it('keeps the first surfaces value across re-renders', () => {
    const seen: unknown[] = [];
    function Capture() {
      seen.push(useChatSurfaces());
      return null;
    }
    const first = fakeChatSurfaces();
    const { rerender } = render(<ChatSurfacesProvider surfaces={first}><Capture /></ChatSurfacesProvider>);
    rerender(<ChatSurfacesProvider surfaces={fakeChatSurfaces()}><Capture /></ChatSurfacesProvider>);
    expect(seen.length).toBeGreaterThan(1);
    expect(new Set(seen).size).toBe(1);
    expect(seen[0]).toBe(first);
  });

  it('McpUiHost renders the injected Host with the same props', () => {
    const Host = vi.fn((p: { title: string }) => <div data-testid="host">{p.title}</div>);
    const props = { title: 'T', html: '<p/>', sandboxProxyUrl: new URL('https://example.test/p') };
    renderWithChatSurfaces(<McpUiHost {...props} />, { surfaces: fakeChatSurfaces({ mcpUi: { Host } }) });
    expect(screen.getByTestId('host').textContent).toBe('T');
    expect(Host.mock.calls[0]![0]).toMatchObject(props);
  });
});

it('the fake catalog inherits base entries, overlays registry components and keeps function metadata', () => {
  const surfaces = fakeChatSurfaces();
  const schema = z.object({ label: z.string() });
  const functionSpec: FunctionSpec = { returnType: 'string', callableFrom: 'agentOnly' };
  const base: Catalog = {
    catalogId: 'base',
    components: new Map<string, ComponentSpec>([
      ['base-only', { kind: 'text', propsSchema: schema }],
      ['shared', { kind: 'button', propsSchema: z.object({}) }],
    ]),
    functions: new Map([['format', functionSpec]]),
  };
  const registry = { list: () => [{ id: 'shared', propsSchema: schema, Component: () => null }] };
  const catalog = surfaces.a2ui.catalogFromRegistry({ registry, catalogId: 'derived' }, { base });
  expect(catalog.catalogId).toBe('derived');
  expect([...catalog.components]).toEqual([
    ['base-only', { kind: 'text', propsSchema: schema }],
    ['shared', { kind: 'container', propsSchema: schema }],
  ]);
  expect([...catalog.functions]).toEqual([['format', functionSpec]]);
  expect(base.components.get('shared')?.kind).toBe('button');
  expect(surfaces.a2ui.catalogFromRegistry({ registry, catalogId: 'standalone' })).toEqual({
    catalogId: 'standalone', components: new Map([['shared', { kind: 'container', propsSchema: schema }]]), functions: new Map(),
  });
});

it('the fake page has no browser model context and never probes the supplied host', () => {
  const candidates = vi.fn(() => [{ registerTool: vi.fn() }]);
  expect(fakeChatSurfaces().page.getModelContext({ host: { candidates } })).toBeUndefined();
  expect(candidates.mock.calls).toEqual([]);
});
