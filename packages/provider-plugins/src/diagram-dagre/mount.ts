/** The vanilla diagram ABI: validate, apply the host theme, then own one SVG view inside the
 * provider's assigned element. Rendering is synchronous, so `ready` is already settled and a bad
 * spec throws from mount or update, where the host's fallback chain catches it. */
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

/** A failed first draw must not leave a half-built figure behind. */
function createView({ element, spec }: { element: HTMLElement; spec: DiagramSpec }): DiagramView {
  try {
    return createDiagramView({ element, spec });
  } catch (error) {
    element.replaceChildren();
    throw error;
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
  assertSupported({ spec: input.spec });
  applyTheme({ element, theme: input.theme });
  const view = createView({ element, spec: input.spec });
  let destroyed = false;
  return {
    ready: Promise.resolve(),
    update(next, _updateOptions = {}) {
      if (destroyed) return;
      assertSupported({ spec: next.spec });
      applyTheme({ element, theme: next.theme });
      view.update(next.spec);
    },
    destroy(_destroyInput = {}, _destroyOptions = {}) {
      if (destroyed) return;
      destroyed = true;
      view.destroy();
    },
  };
}
