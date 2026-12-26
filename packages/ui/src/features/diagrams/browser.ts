/** Framework-free mounting, failure recovery and list fallback. No React imports. */
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { tryRecordFailureReference, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import type {
  DiagramEdge,
  DiagramInstance,
  DiagramRow,
  DiagramProvider,
  DiagramRenderInput,
  DiagramSpec,
  DiagramTheme,
} from '@jini-ai/core/contracts/diagrams';
import { applyDiagramTheme, DEFAULT_DIAGRAM_THEME } from './theme.js';
import { selectDiagramProviders, type DiagramProviderRegistry, type RegisteredDiagramProvider } from './registry.js';
export { applyDiagramTheme } from './theme.js';

export interface MountDiagramOptions {
  readonly theme?: DiagramTheme;
  readonly siteProvider?: string | undefined;
  /** Explicit provider pin for a provider-specific catalog entry. */
  readonly provider?: string | undefined;
  readonly reporter?: Pick<ErrorReporter, 'record'> | undefined;
  readonly onProviderError?: (input: { provider: string; error: unknown }) => void;
}
export interface MountedDiagram extends DiagramInstance {
  readonly ready: Promise<void>;
  update(input: { spec: DiagramSpec; theme?: DiagramTheme }, options?: Record<string, never>): Promise<void>;
}

class InvalidDiagramProviderModuleError extends TypeError {
  readonly code = 'DIAGRAM_PROVIDER_INVALID_MODULE';
}

class DiagramProviderImportError extends Error {
  readonly code = 'DIAGRAM_PROVIDER_IMPORT_FAILED';

  constructor(cause: unknown) {
    super(`Could not import diagram provider: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

/** Dynamic import is native; the host supplies an admitted immutable module URL and loads its CSS
 * at the rendering boundary. No manifest URL is itself a trust grant. */
export async function loadDiagramProvider(
  { url }: { url: string },
  { importModule = ({ url: target }: { url: string }) => import(/* @vite-ignore */ target) }: { importModule?: (input: { url: string }, options?: Record<string, never>) => Promise<unknown> } = {},
): Promise<DiagramProvider<HTMLElement>> {
  let module: { mount?: unknown };
  try {
    module = await importModule({ url }) as { mount?: unknown };
  } catch (cause) {
    throw new DiagramProviderImportError(cause);
  }
  // A successful import can still return a module that cannot satisfy the provider ABI.
  if (typeof module?.mount !== 'function') throw new InvalidDiagramProviderModuleError('Diagram provider must export mount.');
  return module as DiagramProvider<HTMLElement>;
}

// Keep row labels and optional details together in each accessible list item.
export function diagramListRows(rows: readonly DiagramRow[] | undefined): string[] | undefined {
  if (rows === undefined || rows.length === 0) return undefined;
  return Array.from(rows, row => row.detail === undefined ? row.label : `${row.label} (${row.detail})`);
}

const DIAGRAM_LIST_ARROWS = { none: '—', end: '→', both: '↔' } as const;

function diagramListEndpoint(node: string, row: string | undefined): string {
  return row === undefined ? node : `${node}[${row}]`;
}

// Keep each edge's direction and optional label readable in one fallback item.
export function diagramListEdgeText(edge: DiagramEdge): string {
  const from = diagramListEndpoint(edge.from, edge.fromRow);
  const to = diagramListEndpoint(edge.to, edge.toRow);
  const arrow = DIAGRAM_LIST_ARROWS[edge.arrow ?? 'end'];
  const label = edge.label === undefined ? '' : ` (${edge.label})`;
  return `${from} ${arrow} ${to}${label}`;
}

/** Accessible text fallback: every node with its rows, then every edge. Text never becomes markup. */
export function renderDiagramList(
  { element, spec }: { element: HTMLElement; spec: DiagramSpec }, _options: Record<string, never> = {},
): void {
  const doc = element.ownerDocument;
  const figure = doc.createElement('figure'); figure.className = 'jini-diagram-list';
  const caption = doc.createElement('figcaption'); caption.textContent = 'Diagram data';
  const nodes = doc.createElement('ul'); nodes.className = 'jini-diagram-list-nodes';
  for (const node of spec.nodes) {
    const item = doc.createElement('li'); item.dataset.diagramNodeId = node.id;
    const title = doc.createElement('strong'); title.textContent = node.title; item.append(title);
    if (node.subtitle !== undefined) { const subtitle = doc.createElement('span'); subtitle.textContent = ` ${node.subtitle}`; item.append(subtitle); }
    const rowLabels = diagramListRows(node.rows);
    if (rowLabels !== undefined) {
      const rows = doc.createElement('ul');
      rowLabels.forEach((label) => {
        const rowItem = doc.createElement('li');
        rowItem.textContent = label;
        rows.append(rowItem);
      });
      item.append(rows);
    }
    nodes.append(item);
  }
  figure.append(caption, nodes);
  if (spec.edges.length > 0) {
    const edges = doc.createElement('ul'); edges.className = 'jini-diagram-list-edges';
    for (const edge of spec.edges) {
      const item = doc.createElement('li');
      item.textContent = diagramListEdgeText(edge);
      edges.append(item);
    }
    figure.append(edges);
  }
  element.replaceChildren(figure);
}

interface DiagramFrame {
  readonly entry: RegisteredDiagramProvider;
  readonly element: HTMLElement;
  readonly lifetime: AbortController;
  instance?: DiagramInstance;
}

function providerFailure(entry: RegisteredDiagramProvider, cause: unknown, code: string) {
  // Provider codes carry more specific recovery information when available.
  if (cause instanceof Error && 'code' in cause && typeof cause.code === 'string') code = cause.code;
  const message = cause instanceof Error ? cause.message : String(cause);
  const error = Object.assign(new Error(message, { cause }), { code, provider: entry.id });
  // The diagnostic wrapper must retain the provider's field location for host observers.
  if (cause instanceof Error && 'path' in cause && typeof cause.path === 'string') {
    Object.assign(error, { path: cause.path });
  }
  return error;
}

type DiagramFailure = ReturnType<typeof providerFailure>;

function runUntilClosed(frame: DiagramFrame, work: () => void | Promise<void>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const { signal } = frame.lifetime;
    const release = (): void => { signal.removeEventListener('abort', abort); };
    const abort = (): void => { release(); resolve(); };
    signal.addEventListener('abort', abort, { once: true });
    // Keep observing a provider's promise after teardown so its rejection is handled.
    Promise.resolve().then(work).then(() => { release(); resolve(); }, error => { release(); reject(error); });
  });
}

// An update can reuse an instance only while its provider is still preferred.
export function isPreferredDiagram<T extends { readonly entry: { readonly id: string } }>(
  current: T | undefined, preferred: { readonly id: string } | undefined,
): current is T {
  return current !== undefined && preferred?.id === current.entry.id;
}

/** Provider errors never prevent another provider or the list from remaining usable. */
function reportDiagramFailure(options: MountDiagramOptions, error: DiagramFailure): void {
  // A host diagnostic failure must not strand a renderer or hide the list fallback.
  orFallbackSync({ work: () => options.onProviderError?.({ provider: error.provider, error }), step: 'Notify diagram error observer', fallback: undefined });
  if (options.reporter) tryRecordFailureReference({ error, step: `Diagram provider ${error.provider}`, operation: 'diagram.render' }, { reporter: options.reporter });
}

function presentDiagramFrame(
  { element, fallback, frame, failure }: {
    element: HTMLElement; fallback: HTMLElement; frame: DiagramFrame | undefined; failure: DiagramFailure | undefined;
  },
): void {
  fallback.hidden = frame !== undefined;
  const previous = fallback.querySelector('[data-diagram-failure]');
  previous?.remove();
  // No candidate at all is the ordinary empty-provider case; the list alone is the answer.
  if (!failure || frame) return;
  const notice = element.ownerDocument.createElement('p');
  notice.setAttribute('role', 'status');
  notice.dataset.diagramFailure = failure.code;
  notice.textContent = `Diagram rendering failed (${failure.provider}): ${failure.message} The nodes and edges are shown below.`;
  fallback.prepend(notice);
}

function createDiagramFrames(
  { element, fallback, renderer, recordFailure, reportDiagnostic, onFrameError }: {
    element: HTMLElement; fallback: HTMLElement; renderer: HTMLElement;
    recordFailure: (entry: RegisteredDiagramProvider, cause: unknown, code: string) => void;
    reportDiagnostic: (error: DiagramFailure) => void;
    onFrameError: (frame: DiagramFrame, cause: unknown) => void;
  },
) {
  let frame: DiagramFrame | undefined;

  function dispose(): void {
    const previous = frame;
    if (!previous) return;
    // Detach and invalidate before invoking provider code, including callbacks from destroy.
    frame = undefined;
    previous.element.remove();
    previous.lifetime.abort();
    fallback.hidden = false;
    try {
      previous.instance?.destroy({});
    } catch (cause) {
      // The diagram diagnostics port receives the provider code and field location.
      reportDiagnostic(providerFailure(previous.entry, cause, 'DIAGRAM_PROVIDER_DESTROY_FAILED'));
    }
  }

  function failFrame(current: DiagramFrame, cause: unknown): void {
    if (frame !== current) return;
    recordFailure(current.entry, cause, 'DIAGRAM_PROVIDER_RENDER_FAILED');
    dispose();
  }

  async function useFrame(current: DiagramFrame, work: () => void | Promise<void>): Promise<boolean> {
    try {
      // Teardown may run between queuing this work and calling the provider.
      await runUntilClosed(current, () => frame === current ? work() : undefined);
    } catch (cause) {
      failFrame(current, cause);
    }
    return frame === current;
  }

  /** One provider at a time; a failed entry is remembered so the chain advances instead of retrying it. */
  async function attempt(entry: RegisteredDiagramProvider, input: DiagramRenderInput): Promise<boolean> {
    const current: DiagramFrame = {
      entry, element: element.ownerDocument.createElement('div'), lifetime: new AbortController(),
    };
    frame = current;
    renderer.append(current.element);
    return useFrame(current, async () => {
      const provider = await entry.load({});
      // A detached frame cannot mount after a delayed module load.
      if (frame !== current) return;
      current.instance = provider.mount({ element: current.element, applyTheme: applyDiagramTheme, ...input }, {
        onError: cause => onFrameError(current, cause),
      });
      await current.instance.ready;
    });
  }

  return {
    get current() { return frame; },
    dispose, failFrame, useFrame, attempt,
  };
}

function createDiagramFailures(registry: DiagramProviderRegistry, options: MountDiagramOptions) {
  const failed = new Set<string>();
  let failure: DiagramFailure | undefined;

  function recordFailure(entry: RegisteredDiagramProvider, cause: unknown, code: string): void {
    failed.add(entry.id);
    failure = providerFailure(entry, cause, code);
    reportDiagramFailure(options, failure);
  }

  function candidates(spec: DiagramSpec): readonly RegisteredDiagramProvider[] {
    return selectDiagramProviders({ registry, spec }, {
      provider: options.provider, siteProvider: options.siteProvider, excluded: failed,
      onSupportError: (entry, cause) => recordFailure(entry, cause, 'DIAGRAM_PROVIDER_SUPPORT_FAILED'),
    });
  }

  return {
    get last() { return failure; },
    has: (id: string) => failed.has(id),
    recordFailure,
    candidates,
    reset() {
      failed.clear();
      failure = undefined;
    },
  };
}

function createDiagramLifecycle(
  { element, fallback, renderer, registry }: {
    element: HTMLElement; fallback: HTMLElement; renderer: HTMLElement; registry: DiagramProviderRegistry;
  },
  options: MountDiagramOptions,
) {
  const failures = createDiagramFailures(registry, options);
  let destroyed = false;
  let revision = 0;
  let processedSpec: DiagramSpec | undefined;
  let latest: DiagramRenderInput;
  let queue = Promise.resolve();
  const frames = createDiagramFrames({
    element, fallback, renderer, recordFailure: failures.recordFailure, onFrameError,
    reportDiagnostic: error => reportDiagramFailure(options, error),
  });

  function present(token: number): void {
    // Only the latest live request may hide the list or update its diagnostic.
    if (destroyed || token !== revision) return;
    presentDiagramFrame({ element, fallback, frame: frames.current, failure: failures.last });
  }

  function onFrameError(current: DiagramFrame, cause: unknown): void {
    queueMicrotask(() => {
      // Recovery is serialized with updates, and ignored after this frame has been replaced.
      if (frames.current !== current) return;
      frames.failFrame(current, cause);
      queue = queue.then(async () => {
        if (!destroyed && !frames.current) await reconcile(latest, revision);
      });
    });
  }

  async function reconcile(input: DiagramRenderInput, token: number): Promise<void> {
    if (destroyed) return;
    // Re-evaluate transient failures when the host supplies a different spec.
    if (processedSpec !== input.spec) {
      processedSpec = input.spec;
      failures.reset();
    }
    const eligible = failures.candidates(input.spec);
    const current = frames.current;
    if (isPreferredDiagram(current, eligible[0]) && await frames.useFrame(current, () => current.instance!.update(input))) {
      present(token);
      return;
    }
    frames.dispose();
    for (const entry of eligible) {
      // An update failure already excluded this entry, and teardown stops the fallback chain.
      if (destroyed) return;
      if (!failures.has(entry.id) && await frames.attempt(entry, input)) break;
    }
    present(token);
  }

  function submit(input: DiagramRenderInput): Promise<void> {
    if (destroyed) return Promise.resolve();
    revision += 1;
    const token = revision;
    latest = input;
    applyDiagramTheme({ element, theme: input.theme });
    renderDiagramList({ element: fallback, spec: input.spec });
    fallback.hidden = false;
    queue = queue.then(() => reconcile(input, token));
    return queue;
  }

  return {
    submit,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      frames.dispose();
      fallback.remove();
      renderer.remove();
    },
  };
}

/** Mount a vanilla provider into its own child node, keeping the list visible until ready.
 * Updates and teardown invalidate pending loads so stale completions never attach to an
 * unmounted host.
 * @example mountDiagram({ element, spec, registry }, { siteProvider: 'plugin.dagre' })
 */
export function mountDiagram(
  { element, spec, registry }: { element: HTMLElement; spec: DiagramSpec; registry: DiagramProviderRegistry },
  options: MountDiagramOptions = {},
): MountedDiagram {
  const fallback = element.ownerDocument.createElement('div'); fallback.dataset.diagramFallback = '';
  const renderer = element.ownerDocument.createElement('div'); renderer.dataset.diagramRenderer = '';
  element.append(fallback, renderer);
  const lifecycle = createDiagramLifecycle({ element, registry, fallback, renderer }, options);
  let theme = options.theme ?? DEFAULT_DIAGRAM_THEME;
  const ready = lifecycle.submit({ spec, theme });
  return {
    ready,
    update({ spec: nextSpec, theme: nextTheme = theme }) {
      theme = nextTheme;
      return lifecycle.submit({ spec: nextSpec, theme });
    },
    destroy: lifecycle.destroy,
  };
}
