import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';
import { describe, expect, it, vi } from 'vitest';
import type { CanvasInspectPort, CanvasInspection, CanvasSnapshot, DesignCanvasDependencies } from '../index.js';
import { createCanvasHtmlPort, createDesignCanvas } from '../index.js';
import { ancestorHandles, classifyAncestorTag, validComputedBox } from '../commands/inspect.js';
import { parseInlineStyle } from '../commands/inline-style.js';
import { createMemoryCanvasStore } from '../test-support/memory-store.js';

const html = [
  '<main data-agent-element="page" style="color: var(--brand)">',
  '  <section data-agent-element="hero">',
  '    <div data-agent-element="card">',
  '      <button data-agent-element="cta" style="color: var(--brand); background: #ff0000; padding: 12px; margin: 8px !important">Buy</button>',
  '    </div>',
  '  </section>',
  '</main>',
].join('\n');

const seed: CanvasSnapshot = {
  id: 'board',
  revision: 3,
  screens: [{ id: 'screen', html, viewportWidth: 800, width: 800, height: 600, x: 0, y: 0 }],
  hotspots: [],
  components: [{ id: 'buy', text: 'Buy' }],
  instances: [{ screenId: 'screen', handle: 'cta', componentId: 'buy', override: 'Buy now' }],
  tokens: [
    { name: '--brand', type: 'color', value: '#0055ff' },
    { name: '--space', type: 'length', value: '12px' },
    { name: '--danger', type: 'color', value: '#FF0000' },
  ],
  items: [],
  drawing: [],
};

function fixture({ board = seed, inspect }: { board?: CanvasSnapshot; inspect?: CanvasInspectPort } = {}) {
  const store = createMemoryCanvasStore({ boards: [board] });
  const principal = { id: 'owner', kind: 'user', roles: [] } as const;
  const dependencies: DesignCanvasDependencies = {
    store,
    policy: { authorize: () => 'allow' as const },
    html: createCanvasHtmlPort({ scan: scanHtmlRegions }),
    ...(inspect ? { inspect } : {}),
  };
  const canvas = createDesignCanvas(dependencies);
  const call = async (id: string, input: Record<string, unknown>, target = canvas): Promise<unknown> => {
    const registration = target.registrations.find(({ descriptor }) => descriptor.id === id);
    if (!registration) throw new Error('Missing test command');
    return registration.handler({
      principal, run: { id: 'turn' }, executionId: 'execution',
      signal: new AbortController().signal, input: { boardId: 'board', ...input },
    });
  };
  return { canvas, store, dependencies, call };
}

describe('design.screen.inspect', () => {
  it('registers as a read-only command with the element input schema', () => {
    const { canvas } = fixture();
    const entry = canvas.registrations.find(({ descriptor }) => descriptor.id === 'design.screen.inspect');
    expect(entry?.descriptor).toMatchObject({ readOnly: true, sideEffects: 'none' });
    expect(entry?.descriptor.inputSchema).toMatchObject({ required: ['boardId', 'screenId', 'handle'] });
  });

  it('reports declarations, exact and probable tokens, handled ancestors and the linked instance', async () => {
    const { call } = fixture();
    const result = await call('design.screen.inspect', { screenId: 'screen', handle: 'cta' }) as CanvasInspection;
    expect(result).toMatchObject({
      revision: 3,
      screenId: 'screen',
      handle: 'cta',
      declarations: [
        { property: 'color', value: 'var(--brand)', important: false },
        { property: 'background', value: '#ff0000', important: false },
        { property: 'padding', value: '12px', important: false },
        { property: 'margin', value: '8px', important: true },
      ],
      tokens: [{ property: 'color', name: '--brand', value: '#0055ff' }],
      probableTokens: [
        { property: 'background', name: '--danger', type: 'color', value: '#FF0000' },
        { property: 'padding', name: '--space', type: 'length', value: '12px' },
      ],
      ancestorPath: ['page', 'hero', 'card'],
      instance: { screenId: 'screen', handle: 'cta', componentId: 'buy', override: 'Buy now' },
    });
    expect(result.computed).toBeUndefined();
  });

  it('keeps an undefined token reference visible instead of inventing a value', async () => {
    const board = {
      ...seed,
      screens: [{ ...seed.screens[0]!, html: `<div data-agent-element="cta" style='color: var(--missing) /* var(--commented) */; content: "var(--quoted)"'></div>` }],
    };
    const { call } = fixture({ board });
    const result = await call('design.screen.inspect', { screenId: 'screen', handle: 'cta' }) as CanvasInspection;
    expect(result.tokens).toEqual([{ property: 'color', name: '--missing' }]);
    expect(result.probableTokens).toEqual([]);
    expect(result.ancestorPath).toEqual([]);
  });

  it('adds computed box and styles only when the host binds an inspect port', async () => {
    const computed = vi.fn(async () => ({ box: { x: 4, y: 8, width: 120, height: 32 }, styles: { display: 'inline-block' } }));
    const { call } = fixture({ inspect: { computed } });
    const result = await call('design.screen.inspect', { screenId: 'screen', handle: 'cta' }) as CanvasInspection;
    expect(computed).toHaveBeenCalledWith({ screenId: 'screen', handle: 'cta' }, { signal: expect.anything() });
    expect(result.computed).toEqual({ box: { x: 4, y: 8, width: 120, height: 32 }, styles: { display: 'inline-block' } });
  });

  it('rejects a measurement if the board changes while the adapter runs', async () => {
    const computed = vi.fn<CanvasInspectPort['computed']>();
    const { call } = fixture({ inspect: { computed } });
    computed.mockImplementation(async () => {
      await call('design.screen.setViewport', { screenId: 'screen', width: 390, expectedRevision: 3 });
      return { box: { x: 0, y: 0, width: 120, height: 32 }, styles: {} };
    });
    await expect(call('design.screen.inspect', { screenId: 'screen', handle: 'cta' }))
      .rejects.toThrow('The design board changed.');
  });

  it('refuses an adapter result with an unusable box or styles', async () => {
    const badBox = { computed: async () => ({ box: { x: 0, y: 0, width: Number.NaN, height: 1 }, styles: {} }) } as CanvasInspectPort;
    await expect(fixture({ inspect: badBox }).call('design.screen.inspect', { screenId: 'screen', handle: 'cta' }))
      .rejects.toThrow('Details: canvas.inspect.box');
    const badStyles = { computed: async () => ({ box: { x: 0, y: 0, width: 1, height: 1 }, styles: { color: 7 } }) } as unknown as CanvasInspectPort;
    await expect(fixture({ inspect: badStyles }).call('design.screen.inspect', { screenId: 'screen', handle: 'cta' }))
      .rejects.toThrow('Details: canvas.inspect.styles');
  });

  it('names the missing handle and the duplicate-handle screen in its own error', async () => {
    const { call } = fixture();
    await expect(call('design.screen.inspect', { screenId: 'screen', handle: 'absent' }))
      .rejects.toThrow('Details: canvas.inspect.handle-not-found');
    const duplicate = { ...seed, screens: [{ ...seed.screens[0]!, html: '<div data-agent-element="same">a</div><div data-agent-element="same">b</div>' }] };
    await expect(fixture({ board: duplicate }).call('design.screen.inspect', { screenId: 'screen', handle: 'same' }))
      .rejects.toThrow('duplicate element handles');
  });
});

describe('inline style parsing', () => {
  it('keeps quoted semicolons and comments attached without dropping priority or empty values', () => {
    expect(parseInlineStyle('color: red; content: "a;b"; /* c;d */ PADDING: 4px !important; empty: ;')).toEqual([
      { property: 'color', value: 'red', important: false },
      { property: 'content', value: '"a;b"', important: false },
      { property: 'padding', value: '4px', important: true },
    ]);
  });
});

describe('ancestorHandles', () => {
  it.each(['style', 'script'])('skips successive %s blocks without revisiting an earlier closing tag', tag => {
    const source = `<main><${tag}></${tag}><section><${tag}>"</section>"</${tag}><button></button></section></main>`;
    expect(ancestorHandles({
      html: source, start: source.indexOf('<button'),
      handles: new Map([[0, 'page'], [source.indexOf('<section>'), 'card']]),
    })).toEqual(['page', 'card']);
  });

  it('follows explicit nesting, implied closes and raw-text content', () => {
    const nested = '<main data-agent-element="page"><p data-agent-element="copy"><span><div data-agent-element="inner">x</div>';
    const inner = nested.indexOf('<div');
    expect(ancestorHandles({
      html: nested, start: inner,
      handles: new Map([[nested.indexOf('<main'), 'page'], [nested.indexOf('<p '), 'copy'], [inner, 'inner']]),
    })).toEqual(['page']);

    const raw = '<div data-agent-element="outer"><script>document.write("<div>")</script><span data-agent-element="inner">x</span></div>';
    const span = raw.indexOf('<span');
    expect(ancestorHandles({
      html: raw, start: span,
      handles: new Map([[raw.indexOf('<div'), 'outer'], [span, 'inner']]),
    })).toEqual(['outer']);
    expect(ancestorHandles({ html: raw, start: -1, handles: new Map() })).toEqual([]);
  });
});

it('classifies tags by their effect on the ancestor stack and target offset', () => {
  expect(classifyAncestorTag('DIV', undefined, undefined, true)).toStrictEqual({ kind: 'close', tag: 'div' });
  expect(classifyAncestorTag(undefined, undefined, undefined, false)).toBeUndefined();
  expect(classifyAncestorTag(undefined, 'HR', '', true)).toStrictEqual({ kind: 'target', tag: 'hr' });
  expect(classifyAncestorTag(undefined, 'SCRIPT', '/', false)).toStrictEqual({ kind: 'raw', tag: 'script' });
  expect(classifyAncestorTag(undefined, 'HR', '', false)).toBeUndefined();
  expect(classifyAncestorTag(undefined, 'custom-element', '/', false)).toBeUndefined();
  expect(classifyAncestorTag(undefined, 'Div', '', false)).toStrictEqual({ kind: 'push', tag: 'div' });
});

it('accepts computed boxes only when all four values are finite numbers', () => {
  const box = { x: -5, y: 0, width: 0, height: 20 };
  expect(validComputedBox(box)).toBe(true);
  expect(validComputedBox(null)).toBe(false);
  expect(validComputedBox({ x: 0, y: 0, width: 10 })).toBe(false);
  expect(validComputedBox({ ...box, x: '0' })).toBe(false);
  expect(validComputedBox({ ...box, height: Infinity })).toBe(false);
});
