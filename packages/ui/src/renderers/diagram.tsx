/**
 * ArtifactView slot for `.diagram.json` artifacts: a file holding a DiagramSpec renders through
 * the same `Diagram` catalog component A2UI resolves, so a diagram saved as an artifact and one
 * sent in chat look and behave identically.
 */
import type { ComponentType, ReactNode } from 'react';
import { validateDiagramSpec, type DiagramSpec } from '@jini-ai/core/contracts/diagrams';
import { DIAGRAM_COMPONENT_ID } from '../features/diagrams/catalog-manifests.js';
import { diagramSpecSchema } from '../features/diagrams/contract.js';
import { createDiagramInteractiveRegistry } from '../features/diagrams/react.js';
import { createDiagramProviderRegistry } from '../features/diagrams/registry.js';
import { InteractiveUiRegistry } from '../features/interactive-ui/registry.js';
import type { ArtifactViewSlot } from './react/components/ArtifactView.js';

export type DiagramArtifactParse =
  | { readonly ok: true; readonly spec: DiagramSpec }
  | { readonly ok: false; readonly message: string };

// Keep the first schema issue's location and explanation in the artifact diagnostic.
export function diagramArtifactSchemaMessage(issue: { path: readonly (string | number)[]; message?: string } | undefined): string {
  const path = issue?.path.join('.') ?? '';
  return `The diagram artifact does not match a DiagramSpec${path ? ` at "${path}"` : ''}: ${issue?.message ?? 'invalid'}`;
}

/** Parse an artifact body as a DiagramSpec: JSON first, then the wire schema, then referential
 * integrity, each failure naming what is wrong.
 * @example parseDiagramArtifact({ content: '{"nodes":[],"edges":[]}' })
 */
export function parseDiagramArtifact(
  { content }: { content: string | undefined }, _options: Record<string, never> = {},
): DiagramArtifactParse {
  if (content === undefined || content.trim() === '') return { ok: false, message: 'The diagram artifact is empty.' };
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch (error) {
    return { ok: false, message: `The diagram artifact is not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  const parsed = diagramSpecSchema.safeParse(value);
  if (!parsed.success) return { ok: false, message: diagramArtifactSchemaMessage(parsed.error.issues[0]) };
  const problem = validateDiagramSpec({ spec: parsed.data })[0];
  if (problem) return { ok: false, message: `The diagram artifact is invalid: ${problem.message}` };
  return { ok: true, spec: parsed.data };
}

/** A registry with no admitted provider still resolves `Diagram`; it draws the list fallback. */
function createFallbackRegistry(): InteractiveUiRegistry {
  return createDiagramInteractiveRegistry({
    registry: new InteractiveUiRegistry({ entries: [] }),
    providers: createDiagramProviderRegistry({ providers: [] }),
  });
}

export interface DiagramArtifactRendererOptions {
  /** Host registry holding the `Diagram` entry; defaults to the no-provider fallback. */
  readonly registry?: Pick<InteractiveUiRegistry, 'resolveById'> | undefined;
}

/**
 * Build the slot. A host with admitted providers passes its own registry so artifacts draw with
 * the same provider chain as chat.
 * @example slots={{ renderers: { diagram: createDiagramArtifactRenderer({ registry }) } }}
 */
export function createDiagramArtifactRenderer({ registry = createFallbackRegistry() }: DiagramArtifactRendererOptions = {}): ArtifactViewSlot {
  return function DiagramArtifact({ file }: { file: { content?: string | undefined } }): ReactNode {
    const parsed = parseDiagramArtifact({ content: file.content });
    if (!parsed.ok) return <div className="jini-diagram-artifact-error" role="status">{parsed.message}</div>;
    const entry = registry.resolveById({ id: DIAGRAM_COMPONENT_ID });
    if (!entry) return <div className="jini-diagram-artifact-error" role="status">{`No "${DIAGRAM_COMPONENT_ID}" component is registered.`}</div>;
    // The registry narrows every entry to the generic record props; the Diagram entry is the one
    // component whose props are a DiagramSpec, so re-narrow it here (the documented variance cast).
    const DiagramComponent = entry.Component as unknown as ComponentType<DiagramSpec>;
    return <DiagramComponent {...parsed.spec} />;
  };
}

/** Ready-made slot for hosts without a provider snapshot. */
export const diagramArtifactRenderer: ArtifactViewSlot = createDiagramArtifactRenderer();
