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

// Keep the row relationships, direction and optional label together in one fallback item.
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

interface ActiveDiagram { readonly entry: RegisteredDiagramProvider; readonly instance: DiagramInstance }
interface DiagramMountState {
  input: DiagramRenderInput;
  active: ActiveDiagram | undefined;
  readonly failed: Set<string>;
  generation: number;
  revision: number;
  destroyed: boolean;
}
interface DiagramPorts {
  readonly element: HTMLElement;
  readonly registry: DiagramProviderRegistry;
  readonly options: MountDiagramOptions;
  readonly fallback: HTMLElement;
  readonly renderer: HTMLElement;
  readonly state: DiagramMountState;
}

function createDiagramPresentation({ element, registry, options, fallback, renderer, state }: DiagramPorts) {
  /** Provider errors never prevent another provider or the list from remaining usable. */
  function report({ entry, error, cleanup = false }: { entry: RegisteredDiagramProvider; error: unknown; cleanup?: boolean }): void {
    // A host diagnostic failure must not strand a renderer or hide the list fallback.
    orFallbackSync({ work: () => options.onProviderError?.({ provider: entry.id, error }), step: 'Notify diagram error observer', fallback: undefined });
    if (cleanup) tryRecordFailureReference({ error, step: 'Close diagram provider', operation: 'diagram.render' }, { reporter: options.reporter });
  }

  function dispose(): void {
    const previous = state.active; state.active = undefined;
    if (previous) {
      try { previous.instance.destroy({}); } catch (error) { report({ entry: previous.entry, error, cleanup: true }); }
    }
    renderer.replaceChildren(); fallback.hidden = false;
  }

  function showList(): void {
    applyDiagramTheme({ element, theme: state.input.theme });
    renderDiagramList({ element: fallback, spec: state.input.spec });
    fallback.hidden = false;
  }

  function candidates(): readonly RegisteredDiagramProvider[] {
    return selectDiagramProviders({ registry, spec: state.input.spec }, { siteProvider: options.siteProvider, provider: options.provider })
      .filter(({ id }) => !state.failed.has(id));
  }

  function isStale({ token, revision }: { token: number; revision?: number }): boolean {
    return state.destroyed || token !== state.generation || (revision !== undefined && revision !== state.revision);
  }

  function showFailure({ token }: { token: number }): void {
    // No candidate at all is the ordinary empty-provider case; the list alone is the answer.
    if (isStale({ token }) || state.failed.size === 0) return;
    const notice = fallback.ownerDocument.createElement('p');
    notice.setAttribute('role', 'status'); notice.dataset.diagramFailure = '';
    notice.textContent = 'Diagram rendering failed. The nodes and edges are shown below.';
    fallback.querySelector('[data-diagram-failure]')?.remove();
    fallback.prepend(notice);
  }

  return { report, dispose, showList, candidates, isStale, showFailure };
}

type DiagramPresentation = ReturnType<typeof createDiagramPresentation>;

/** One provider at a time; a failed entry is remembered so the chain advances instead of retrying it. */
function createDiagramAttempt({ element, renderer, fallback, state }: DiagramPorts, { report, dispose, candidates, isStale, showFailure }: DiagramPresentation) {
  return async function attempt({ token }: { token: number }): Promise<void> {
    for (const entry of candidates()) {
      const renderRevision = state.revision;
      try {
        const provider = await entry.load({});
        if (isStale({ token })) return;
        const frame = element.ownerDocument.createElement('div'); renderer.replaceChildren(frame);
        const instance = provider.mount({ element: frame, applyTheme: applyDiagramTheme, ...state.input });
        state.active = { entry, instance };
        await instance.ready;
        if (isStale({ token, revision: renderRevision })) return;
        state.failed.clear(); fallback.hidden = true; return;
      } catch (error) {
        if (isStale({ token, revision: renderRevision })) return;
        state.failed.add(entry.id); report({ entry, error }); dispose();
      }
    }
    showFailure({ token });
  };
}

type DiagramAttempt = ReturnType<typeof createDiagramAttempt>;

// An update can reuse an instance only while its provider is still preferred.
export function isPreferredDiagram<T extends { readonly entry: { readonly id: string } }>(
  current: T | undefined, preferred: { readonly id: string } | undefined,
): current is T {
  return current !== undefined && preferred?.id === current.entry.id;
}

function createMountedDiagram(
  { fallback, renderer, state }: DiagramPorts,
  { report, dispose, showList, candidates, isStale }: DiagramPresentation,
  attempt: DiagramAttempt,
  ready: Promise<void>,
): MountedDiagram {
  return {
    ready,
    async update({ spec: nextSpec, theme = state.input.theme }, _options = {}) {
      if (state.destroyed) return;
      state.revision += 1;
      const updateRevision = state.revision;
      state.input = { spec: nextSpec, theme }; showList();
      const preferred = candidates()[0];
      const current = state.active;
      if (isPreferredDiagram(current, preferred)) {
        try {
          await current.instance.update(state.input);
          if (!isStale({ token: state.generation, revision: updateRevision }) && state.active === current) fallback.hidden = true;
          return;
        } catch (error) {
          if (isStale({ token: state.generation, revision: updateRevision }) || state.active !== current) return;
          state.failed.add(current.entry.id); report({ entry: current.entry, error });
        }
      }
      state.generation += 1; dispose(); await attempt({ token: state.generation });
    },
    destroy(_input = {}, _options = {}) {
      if (state.destroyed) return;
      state.destroyed = true; state.generation += 1; dispose(); fallback.remove(); renderer.remove();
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
  const state: DiagramMountState = {
    input: { spec, theme: options.theme ?? DEFAULT_DIAGRAM_THEME },
    active: undefined, failed: new Set<string>(), generation: 0, revision: 0, destroyed: false,
  };
  const ports: DiagramPorts = { element, registry, options, fallback, renderer, state };
  const presentation = createDiagramPresentation(ports);
  const attempt = createDiagramAttempt(ports, presentation);
  presentation.showList();
  const ready = attempt({ token: state.generation });
  return createMountedDiagram(ports, presentation, attempt, ready);
}
