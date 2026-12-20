import { describe, expect, it, vi } from 'vitest';
import type { DiagramMountOptions, DiagramProvider, DiagramProviderEntry, DiagramSpec } from '@jini-ai/core/contracts/diagrams';
import { diagramListEdgeText, diagramListRows, isPreferredDiagram, loadDiagramProvider, mountDiagram } from '../browser.js';
import { createDiagramProviderRegistry } from '../registry.js';

const spec: DiagramSpec = { nodes: [{ id: 'a', title: 'A' }], edges: [] };
function host(): HTMLElement {
  const element = document.createElement('div'); document.body.append(element); return element;
}

describe('loadDiagramProvider', () => {
  it('imports the admitted module URL and requires a mount export', async () => {
    const urls: string[] = [];
    const module = { mount: () => ({ update() {}, destroy() {} }) };
    const loaded = await loadDiagramProvider({ url: '/verified/provider.js' }, { importModule: async ({ url }) => { urls.push(url); return module; } });
    expect(loaded).toBe(module);
    expect(urls).toEqual(['/verified/provider.js']);
    await expect(loadDiagramProvider({ url: '/bad.js' }, { importModule: async () => ({}) })).rejects.toThrow('Diagram provider must export mount.');
  });

  it('codes invalid module exports and preserves import failures as causes', async () => {
    await expect(loadDiagramProvider({ url: '/bad.js' }, { importModule: async () => ({ mount: 'invalid' }) }))
      .rejects.toMatchObject({ code: 'DIAGRAM_PROVIDER_INVALID_MODULE', message: 'Diagram provider must export mount.' });
    const cause = new Error('Bundle integrity check failed.');
    await expect(loadDiagramProvider({ url: '/bad.js' }, { importModule: async () => { throw cause; } }))
      .rejects.toMatchObject({
        code: 'DIAGRAM_PROVIDER_IMPORT_FAILED',
        message: 'Could not import diagram provider: Bundle integrity check failed.',
        cause,
      });
  });
});

describe('mountDiagram', () => {
  it('shows the list while no provider is admitted', async () => {
    const element = host();
    const mounted = mountDiagram({ element, spec, registry: createDiagramProviderRegistry({ providers: [] }) });
    await mounted.ready;
    expect(element.querySelector('.jini-diagram-list')).not.toBeNull();
    expect(element.querySelector('[data-diagram-failure]')).toBeNull();
    mounted.destroy({});
  });

  it('shows actual arrow modes and both row references in the no-provider list', async () => {
    const element = host();
    const relationshipSpec: DiagramSpec = {
      nodes: ['a', 'b'].map(id => ({ id, title: id, rows: [{ id: 'id', label: 'ID' }, { id: 'owner', label: 'Owner' }] })),
      edges: [
        { from: 'a', to: 'b' },
        { from: 'a', fromRow: 'id', to: 'b', toRow: 'owner', arrow: 'end' },
        { from: 'a', fromRow: 'owner', to: 'b', toRow: 'id', arrow: 'both', label: 'reciprocal' },
        { from: 'a', fromRow: 'id', to: 'b', toRow: 'owner', arrow: 'none' },
        { from: 'a', to: 'b', toRow: 'id' },
      ],
    };
    const mounted = mountDiagram({ element, spec: relationshipSpec, registry: createDiagramProviderRegistry({ providers: [] }) });
    await mounted.ready;
    expect(Array.from(element.querySelectorAll('.jini-diagram-list-edges li'), item => item.textContent)).toEqual([
      'a → b', 'a[id] → b[owner]', 'a[owner] ↔ b[id] (reciprocal)', 'a[id] — b[owner]', 'a → b[id]',
    ]);
    mounted.destroy({});
  });

  it('falls through a failing provider to the next one', async () => {
    const drawn: string[] = [];
    const providers = createDiagramProviderRegistry({ providers: [
      { id: 'broken', kinds: ['diagram'], enabled: true, load: async () => { throw new Error('bundle missing'); } },
      { id: 'good', kinds: ['diagram'], enabled: true, load: async () => ({ mount: ({ element }) => {
        drawn.push('good'); element.textContent = 'good';
        return { update() {}, destroy() {} };
      } }) },
    ] });
    const element = host();
    const errors: unknown[] = [];
    const mounted = mountDiagram({ element, spec, registry: providers }, { onProviderError: ({ provider, error }) => errors.push([provider, (error as Error).message]) });
    await mounted.ready;
    expect(drawn).toEqual(['good']);
    expect(errors).toEqual([['broken', 'bundle missing']]);
    expect(element.querySelector('[data-diagram-renderer]')!.textContent).toBe('good');
    mounted.destroy({});
  });

  it('keeps the list and shows a failure notice when every provider fails', async () => {
    const providers = createDiagramProviderRegistry({ providers: [
      { id: 'broken', kinds: ['diagram'], enabled: true, load: async () => { throw new Error('bundle missing'); } },
    ] });
    const element = host();
    const mounted = mountDiagram({ element, spec, registry: providers });
    await mounted.ready;
    expect(element.querySelector('[data-diagram-failure]')!.textContent).toContain('Diagram rendering failed');
    expect(element.querySelector('.jini-diagram-list')).not.toBeNull();
    mounted.destroy({});
  });

  it('pins an explicit provider ahead of the site default', async () => {
    const drawn: string[] = [];
    const recorder = (id: string) => ({ id, kinds: ['diagram'], enabled: true, load: async () => ({ mount: ({ element }: { element: HTMLElement }) => {
      drawn.push(id); element.textContent = id;
      return { update() {}, destroy() {} };
    } }) });
    const providers = createDiagramProviderRegistry({ providers: [recorder('plugin.site'), recorder('plugin.explicit')] });
    const element = host();
    const mounted = mountDiagram({ element, spec, registry: providers }, { siteProvider: 'plugin.site', provider: 'plugin.explicit' });
    await mounted.ready;
    expect(drawn).toEqual(['plugin.explicit']);
    mounted.destroy({});
  });

  it('updates the active provider and destroys it, ignoring later updates', async () => {
    const events: string[] = [];
    const providers = createDiagramProviderRegistry({ providers: [
      { id: 'test', kinds: ['diagram'], enabled: true, load: async () => ({ mount: () => ({
        update({ spec: next }) { events.push(`update:${next.nodes.length}`); },
        destroy() { events.push('destroy'); },
      }) }) },
    ] });
    const element = host();
    const mounted = mountDiagram({ element, spec, registry: providers });
    await mounted.ready;
    await mounted.update({ spec: { ...spec, nodes: [...spec.nodes, { id: 'b', title: 'B' }] } });
    expect(events).toEqual(['update:2']);
    mounted.destroy({}); mounted.destroy({});
    await mounted.update({ spec });
    expect(events).toEqual(['update:2', 'destroy']);
  });
});

it('formats fallback row labels in order, including an explicitly empty detail', () => {
  expect(diagramListRows(undefined)).toBeUndefined();
  expect(diagramListRows([])).toBeUndefined();
  expect(diagramListRows([{ id: '1', label: 'Name' }, { id: '2', label: 'Type', detail: '' }]))
    .toEqual(['Name', 'Type ()']);
});

it('reuses only the active instance of the preferred provider', () => {
  const current = { entry: { id: 'a' } };
  expect(isPreferredDiagram(current, { id: 'a' })).toBe(true);
  expect(isPreferredDiagram(current, { id: 'b' })).toBe(false);
  expect(isPreferredDiagram(current, undefined)).toBe(false);
  expect(isPreferredDiagram(undefined, { id: 'a' })).toBe(false);
});

it('preserves edge direction and distinguishes empty labels from missing labels', () => {
  expect(diagramListEdgeText({ from: 'a', to: 'b' })).toBe('a → b');
  expect(diagramListEdgeText({ from: 'b', to: 'a', label: '' })).toBe('b → a ()');
});

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function fallbackOf(element: HTMLElement): HTMLElement {
  return element.querySelector<HTMLElement>('[data-diagram-fallback]')!;
}

function entry(id: string, mount: DiagramProvider<HTMLElement>['mount']): DiagramProviderEntry<HTMLElement> {
  return { id, kinds: ['diagram'], enabled: true, load: async () => ({ mount }) };
}

it('preserves a provider diagnostic field path when falling back', async () => {
  const cause = Object.assign(new Error('Invalid diagram edge'), {
    code: 'DIAGRAM_PROVIDER_UNSUPPORTED_SPEC', path: 'edges.0',
  });
  const provider = entry('bad', () => { throw cause; });
  const element = host();
  const onProviderError = vi.fn();
  const registry = createDiagramProviderRegistry({ providers: [provider] });
  const mounted = mountDiagram({ element, spec, registry }, { onProviderError });
  await mounted.ready;
  expect(onProviderError).toHaveBeenCalledWith({
    provider: 'bad',
    error: expect.objectContaining({ code: cause.code, path: cause.path, cause, message: cause.message }),
  });
  expect(fallbackOf(element).hidden).toBe(false);
  mounted.destroy();
});

it('reports a throwing support check and still mounts an eligible provider', async () => {
  const cause = new Error('Cannot check capabilities');
  const good = entry('good', ({ element }) => {
    element.textContent = 'Eligible diagram';
    return { update() {}, destroy() {} };
  });
  const bad = { ...good, id: 'bad', supports() { throw cause; } };
  const element = host();
  const onProviderError = vi.fn();
  const registry = createDiagramProviderRegistry({ providers: [good, bad] });
  const mounted = mountDiagram({ element, spec, registry }, { onProviderError });
  await mounted.ready;
  expect(onProviderError).toHaveBeenCalledWith({
    provider: 'bad', error: expect.objectContaining({ code: 'DIAGRAM_PROVIDER_SUPPORT_FAILED', cause, message: cause.message }),
  });
  expect(element.querySelector('[data-diagram-renderer]')!.textContent).toBe('Eligible diagram');
  expect(fallbackOf(element).hidden).toBe(true);
  mounted.destroy();
});

it('recovers from a late provider callback, ignoring further callbacks from its frame', async () => {
  let notify: DiagramMountOptions['onError'];
  const destroy = vi.fn();
  const nextMounted = deferred();
  const first = entry('first', ({ element }, options) => {
    notify = options?.onError;
    element.textContent = 'First';
    return { update() {}, destroy };
  });
  const second = entry('second', ({ element }) => {
    element.textContent = 'Second';
    nextMounted.resolve();
    return { update() {}, destroy() {} };
  });
  const element = host();
  const onProviderError = vi.fn();
  const registry = createDiagramProviderRegistry({ providers: [first, second] });
  const mounted = mountDiagram({ element, spec, registry }, { onProviderError });
  await mounted.ready;
  await mounted.update({ spec: { ...spec, nodes: [{ id: 'a', title: 'Updated' }] } });
  const cause = new Error('Layer paint failed');
  expect(notify).toBeTypeOf('function');
  notify!(cause);
  await nextMounted.promise;
  notify!(new Error('Obsolete callback'));
  await Promise.resolve();
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(onProviderError).toHaveBeenCalledTimes(1);
  expect(onProviderError).toHaveBeenCalledWith({
    provider: 'first', error: expect.objectContaining({ code: 'DIAGRAM_PROVIDER_RENDER_FAILED', cause, message: cause.message }),
  });
  expect(element.querySelector('[data-diagram-renderer]')!.textContent).toBe('Second');
  mounted.destroy();
});

it('keeps the list through a pending readiness rejection during update', async () => {
  const firstReady = deferred();
  const started = deferred();
  const update = vi.fn();
  const destroy = vi.fn();
  const cause = new Error('First draw failed');
  const first = entry('first', () => {
    started.resolve();
    return { ready: firstReady.promise, update, destroy };
  });
  const element = host();
  const onProviderError = vi.fn();
  const registry = createDiagramProviderRegistry({ providers: [first] });
  const mounted = mountDiagram({ element, spec, registry }, { onProviderError });
  await started.promise;
  const updated = mounted.update({ spec, theme: { mode: 'dark' } });
  await Promise.resolve();
  const visibleWhilePending = !fallbackOf(element).hidden;
  firstReady.reject(cause);
  await Promise.all([mounted.ready, updated]);
  expect(visibleWhilePending).toBe(true);
  expect(update).not.toHaveBeenCalled();
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(onProviderError).toHaveBeenCalledWith({
    provider: 'first', error: expect.objectContaining({ code: 'DIAGRAM_PROVIDER_RENDER_FAILED', cause }),
  });
  expect(fallbackOf(element).hidden).toBe(false);
  expect(fallbackOf(element).querySelector('[data-diagram-failure]')!.textContent).toContain(cause.message);
  expect(fallbackOf(element).querySelector('.jini-diagram-list')!.textContent).toContain('A');
  mounted.destroy();
});

it('paints updates in submission order even when the second result resolves first', async () => {
  const gates = [deferred(), deferred()];
  const firstUpdate = deferred();
  const paints: string[] = [];
  const provider = entry('ordered', ({ element }) => {
    let call = 0;
    return {
      async update({ spec: next }) {
        const gate = gates[call++]!;
        firstUpdate.resolve();
        await gate.promise;
        element.textContent = next.nodes[0]!.title;
        paints.push(element.textContent);
      },
      destroy() {},
    };
  });
  const element = host();
  const registry = createDiagramProviderRegistry({ providers: [provider] });
  const mounted = mountDiagram({ element, spec, registry });
  await mounted.ready;
  const first = mounted.update({ spec: { ...spec, nodes: [{ id: 'a', title: 'First' }] } });
  const second = mounted.update({ spec: { ...spec, nodes: [{ id: 'a', title: 'Second' }] } });
  await firstUpdate.promise;
  gates[1]!.resolve();
  await Promise.resolve();
  gates[0]!.resolve();
  await Promise.all([first, second]);
  expect(paints).toEqual(['First', 'Second']);
  expect(element.querySelector('[data-diagram-renderer]')!.textContent).toBe('Second');
  mounted.destroy();
});

it('retries a provider that failed on the previous spec', async () => {
  const mount = vi.fn<DiagramProvider<HTMLElement>['mount']>()
    .mockImplementationOnce(() => { throw new Error('Temporary drawing failure'); })
    .mockImplementation(({ element, spec: next }) => {
      element.textContent = next.nodes[0]!.title;
      return { update() {}, destroy() {} };
    });
  const element = host();
  const registry = createDiagramProviderRegistry({ providers: [entry('retry', mount)] });
  const mounted = mountDiagram({ element, spec, registry });
  await mounted.ready;
  expect(fallbackOf(element).hidden).toBe(false);
  await mounted.update({ spec: { ...spec, nodes: [{ id: 'a', title: 'Repainted' }] } });
  expect(mount).toHaveBeenCalledTimes(2);
  expect(element.querySelector('[data-diagram-renderer]')!.textContent).toBe('Repainted');
  expect(fallbackOf(element).hidden).toBe(true);
  mounted.destroy();
});

it('tears down a pending frame once and makes its readiness and callbacks obsolete', async () => {
  const readiness = deferred();
  const started = deferred();
  const destroy = vi.fn();
  const update = vi.fn();
  const onProviderError = vi.fn();
  let frame!: HTMLElement;
  let notify: DiagramMountOptions['onError'];
  const provider = entry('pending', ({ element }, options) => {
    frame = element;
    notify = options?.onError;
    started.resolve();
    return { ready: readiness.promise, update, destroy };
  });
  const element = host();
  const registry = createDiagramProviderRegistry({ providers: [provider] });
  const mounted = mountDiagram({ element, spec, registry }, { onProviderError });
  await started.promise;
  const updated = mounted.update({ spec });
  mounted.destroy();
  mounted.destroy();
  notify?.(new Error('Obsolete callback'));
  readiness.reject(new Error('Obsolete readiness'));
  await Promise.all([mounted.ready, updated]);
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(update).not.toHaveBeenCalled();
  expect(onProviderError).not.toHaveBeenCalled();
  expect(frame.parentElement).toBeNull();
  expect(element.children).toHaveLength(0);
});
