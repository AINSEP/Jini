import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { McpUiHost, useChatSurfaces, ChatSurfacesProvider } from '../surfaces.js';
import { fakeChatSurfaces, renderWithChatSurfaces } from './fake-chat-surfaces.js';
import { createLabCatalog } from '@jini-ai/protocol/a2ui';
import { z } from 'zod/v3';

function Probe() {
  useChatSurfaces();
  return null;
}

describe('ChatSurfacesProvider', () => {
  it('the fake catalog preserves base components and functions while registry components win collisions', () => {
    const surfaces = fakeChatSurfaces();
    const base = createLabCatalog({});
    const propsSchema = z.object({ text: z.string() });
    const registry = { list: () => [{ id: 'Text', propsSchema, Component: () => null }] };
    const catalog = surfaces.a2ui.catalogFromRegistry({ registry, catalogId: 'extended-catalog' }, { base });
    expect(catalog.catalogId).toBe('extended-catalog');
    expect(catalog.components.get('Text')).toEqual({ kind: 'container', propsSchema });
    expect(catalog.components.get('Column')).toEqual(base.components.get('Column'));
    expect(base.components.has('Column')).toBe(true);
    expect(catalog.functions).toEqual(base.functions);
    expect(base.functions.has('greetUser')).toBe(true);
    expect(catalog.functions).not.toBe(base.functions);
    expect(base.components.get('Text')).not.toEqual({ kind: 'container', propsSchema });
  });

  it('the fake catalog without a base contains only registry components and exposes no page tools', () => {
    const surfaces = fakeChatSurfaces();
    const propsSchema = z.object({ title: z.string() });
    const registry = { list: () => [{ id: 'LocalCard', propsSchema, Component: () => null }] };
    const catalog = surfaces.a2ui.catalogFromRegistry({ registry, catalogId: 'local-only' });
    expect(catalog.catalogId).toBe('local-only');
    expect([...catalog.components]).toEqual([['LocalCard', { kind: 'container', propsSchema }]]);
    expect([...catalog.functions]).toEqual([]);
    const candidates = vi.fn(() => [{ registerTool: vi.fn() }]);
    expect(surfaces.page.getModelContext({ host: { candidates } })).toBeUndefined();
    expect(candidates).not.toHaveBeenCalled();
  });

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
