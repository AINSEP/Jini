/** Headless admission for the layered SVG diagram provider: it draws every structurally valid spec. */
import { validateDiagramSpec, type DiagramSpec } from '@jini-ai/core/contracts/diagrams';

export const DAGRE_PROVIDER_ID = 'plugin.dagre';

/** Diagram shapes this provider draws. A spec carries no kind, so these describe capability, not admission. */
export const DAGRE_KINDS = ['graph', 'er', 'flowchart', 'journey'] as const;

/** Refuse only specs the validator rejects (a dangling edge, a duplicate id); size is never a reason
 * to refuse (owner rule 12-15). O(nodes + edges) time and space.
 * @example supportsDagreSpec({ spec })
 */
export function supportsDagreSpec({ spec }: { spec: DiagramSpec }, _options: Record<string, never> = {}): boolean {
  return validateDiagramSpec({ spec }).length === 0;
}
