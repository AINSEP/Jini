/** The vanilla diagram ABI: validate, apply the host theme, then own one SVG view inside the
 * provider's assigned element. Large draws yield before starting so teardown can cancel them. */
import {
  validateDiagramSpec,
  type DiagramInstance,
  type DiagramMountOptions,
  type DiagramRenderInput,
  type DiagramSpec,
  type DiagramThemeApplier,
} from '@jini-ai/core/contracts/diagrams';
import { createDiagramView, type DiagramView } from './render.js';

export class UnsupportedDiagramSpecError extends Error {
  readonly code = 'DIAGRAM_PROVIDER_UNSUPPORTED_SPEC';
  readonly path?: string | undefined;

  constructor(detail?: string, path?: string) {
    super(detail === undefined ? 'Unsupported diagram specification.' : `Unsupported diagram specification: ${detail}`);
    this.name = 'UnsupportedDiagramSpecError';
    this.path = path;
  }
}

/** Throws the validator's own message, which names the bad node, row or edge id. */
function assertSupported({ spec }: { spec: DiagramSpec }): void {
  const issue = validateDiagramSpec({ spec })[0];
  // Mount and update expose the same field location used by the artifact validator.
  if (issue !== undefined) throw new UnsupportedDiagramSpecError(issue.message, issue.path);
}

/** Keep ordinary diagrams synchronous while giving larger draws a cancellable task boundary. */
function scheduleDraw(spec: DiagramSpec, signal: AbortSignal, draw: () => void): void | Promise<void> {
  const elements = spec.nodes.reduce((count, node) => count + 1 + (node.rows?.length ?? 0), spec.edges.length);
  if (elements <= 1024) return draw();
  return new Promise<void>((resolve, reject) => {
    // Teardown can happen before the next task starts.
    const abort = (): void => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      try { draw(); resolve(); } catch (error) { reject(error); }
    }, 0);
    signal.addEventListener('abort', abort, { once: true });
  });
}

function renderWithDiagnostics(draw: () => void): void {
  try {
    draw();
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw Object.assign(new Error(`Dagre could not draw the diagram: ${detail}`, { cause }), { code: 'DIAGRAM_DRAW_FAILED' });
  }
}

/**
 * Mount/update/destroy implements the UI vanilla ABI; no host framework is shared.
 * @throws {UnsupportedDiagramSpecError} The spec is structurally invalid (see `supportsDagreSpec`).
 * @example mount({ element, spec, theme, applyTheme })
 */
export function mount(
  { element, applyTheme, ...input }: DiagramRenderInput & { element: HTMLElement; applyTheme: DiagramThemeApplier<HTMLElement> },
  _options: DiagramMountOptions = {},
): DiagramInstance {
  const lifetime = new AbortController();
  let view: DiagramView | undefined;
  let pending: AbortController | undefined;

  function draw(next: DiagramRenderInput): void | Promise<void> {
    assertSupported({ spec: next.spec });
    // A newer valid input supersedes a scheduled draw, including for direct provider callers.
    pending?.abort();
    pending = new AbortController();
    return scheduleDraw(next.spec, pending.signal, () => {
      renderWithDiagnostics(() => {
        applyTheme({ element, theme: next.theme });
        // The view is created by the first draw, including when that draw was scheduled.
        if (view) view.update(next.spec);
        else view = createDiagramView({ element, spec: next.spec });
      });
    });
  }

  /** A failed first draw must not leave a half-built figure behind. */
  function clearFailedMount(error: unknown): never {
    element.replaceChildren();
    throw error;
  }

  let ready: Promise<void>;
  try {
    ready = Promise.resolve(draw(input)).catch(clearFailedMount);
  } catch (error) {
    return clearFailedMount(error);
  }

  return {
    ready,
    update(next, _updateOptions = {}) {
      return lifetime.signal.aborted ? undefined : draw(next);
    },
    destroy(_destroyInput = {}, _destroyOptions = {}) {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      pending?.abort();
      view?.destroy();
    },
  };
}
