/**
 * ArtifactView slot for `.diagram.json` artifacts: a file holding a DiagramSpec renders through
 * the same `Diagram` catalog component A2UI resolves, so a diagram saved as an artifact and one
 * sent in chat look and behave identically.
 */
import type { ComponentType, ReactNode } from 'react';
import { validateDiagramSpec, type DiagramSpec } from '@jini-ai/core/contracts/diagrams';
import { DIAGRAM_COMPONENT_ID } from '../features/diagrams/catalog-manifests.js';
import { diagramArtifactSchemaMessage, diagramSpecSchema } from '../features/diagrams/contract.js';
import { DiagramHost } from '../features/diagrams/react.js';
import { createDiagramProviderRegistry } from '../features/diagrams/registry.js';
import type { InteractiveUiRegistry } from '../features/interactive-ui/registry.js';
import type { ArtifactViewSlot } from './react/components/ArtifactView.js';

export type DiagramArtifactParse =
  | { readonly ok: true; readonly spec: DiagramSpec }
  | {
      readonly ok: false;
      readonly code: 'DIAGRAM_ARTIFACT_EMPTY' | 'DIAGRAM_ARTIFACT_INVALID_JSON'
        | 'DIAGRAM_ARTIFACT_INVALID_SHAPE' | 'DIAGRAM_ARTIFACT_INVALID_REFERENCE';
      readonly message: string;
      readonly path?: string;
      readonly cause?: unknown;
    };

/** Parse an artifact body as a DiagramSpec: JSON first, then the wire schema, then referential
 * integrity, each failure naming what is wrong.
 * @example parseDiagramArtifact({ content: '{"nodes":[],"edges":[]}' })
 */
export function parseDiagramArtifact(
  { content }: { content: string | undefined }, _options: Record<string, never> = {},
): DiagramArtifactParse {
  // Whitespace-only files have no JSON value to diagnose.
  if (content === undefined || content.trim() === '') {
    return { ok: false, code: 'DIAGRAM_ARTIFACT_EMPTY', message: 'The diagram artifact is empty.' };
  }
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch (cause) {
    return {
      ok: false, code: 'DIAGRAM_ARTIFACT_INVALID_JSON', cause,
      message: `The diagram artifact is not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
    };
  }
  const parsed = diagramSpecSchema.safeParse(value);
  // The wire parser owns field paths and diagnostics for structurally invalid input.
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false, code: 'DIAGRAM_ARTIFACT_INVALID_SHAPE', cause: parsed.error,
      path: issue?.path.join('.') ?? '', message: diagramArtifactSchemaMessage(issue),
    };
  }
  const problem = validateDiagramSpec({ spec: parsed.data })[0];
  // Referential problems carry an id-based path from the shared DiagramSpec validator.
  if (problem) {
    return {
      ok: false, code: 'DIAGRAM_ARTIFACT_INVALID_REFERENCE', path: problem.path,
      message: `The diagram artifact is invalid at "${problem.path}": ${problem.message}`,
    };
  }
  return { ok: true, spec: parsed.data };
}

/** With no admitted provider, the Diagram host draws the list fallback directly. */
const fallbackProviders = createDiagramProviderRegistry({ providers: [] });

export interface DiagramArtifactRendererOptions {
  /** Host registry holding the `Diagram` entry; defaults to the no-provider fallback. */
  readonly registry?: Pick<InteractiveUiRegistry, 'resolveById'> | undefined;
}

/**
 * Build the slot. A host with admitted providers passes its own registry so artifacts draw with
 * the same provider chain as chat.
 * @example slots={{ renderers: { diagram: createDiagramArtifactRenderer({ registry }) } }}
 */
export function createDiagramArtifactRenderer({ registry }: DiagramArtifactRendererOptions = {}): ArtifactViewSlot {
  return function DiagramArtifact({ file }: { file: { content?: string | undefined } }): ReactNode {
    const parsed = parseDiagramArtifact({ content: file.content });
    if (!parsed.ok) return <div className="jini-diagram-artifact-error" role="status" data-error-code={parsed.code}>{parsed.message}</div>;
    if (!registry) return <DiagramHost spec={parsed.spec} registry={fallbackProviders} />;
    const entry = registry.resolveById({ id: DIAGRAM_COMPONENT_ID });
    if (!entry) return <div className="jini-diagram-artifact-error" role="status" data-error-code="DIAGRAM_COMPONENT_UNREGISTERED">{`No "${DIAGRAM_COMPONENT_ID}" component is registered.`}</div>;
    // The registry narrows every entry to the generic record props; the Diagram entry is the one
    // component whose props are a DiagramSpec, so re-narrow it here (the documented variance cast).
    const DiagramComponent = entry.Component as unknown as ComponentType<DiagramSpec>;
    return <DiagramComponent {...parsed.spec} />;
  };
}

/** Ready-made slot for hosts without a provider snapshot. */
export const diagramArtifactRenderer: ArtifactViewSlot = createDiagramArtifactRenderer();
