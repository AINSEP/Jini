/** Diagram spec validation (the wire side). The provider ABI lives in `@jini-ai/core/contracts/diagrams`. */
import { z } from 'zod/v3';
import { validateDiagramSpec, type DiagramSpec } from '@jini-ai/core/contracts/diagrams';

const rowSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  detail: z.string().optional(),
  badge: z.string().optional(),
}).strict();

const nodeSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  subtitle: z.string().optional(),
  rows: z.array(rowSchema).optional(),
  icon: z.string().optional(),
  imageUrl: z.string().optional(),
  tone: z.string().optional(),
}).strict();

const edgeSchema = z.object({
  id: z.string().min(1).optional(),
  from: z.string().min(1),
  to: z.string().min(1),
  fromRow: z.string().min(1).optional(),
  toRow: z.string().min(1).optional(),
  label: z.string().optional(),
  arrow: z.enum(['none', 'end', 'both']).optional(),
  style: z.enum(['solid', 'dashed']).optional(),
}).strict();

/** One neutral spec; no count caps on nodes, edges or rows (owner rule 12-15). Referential integrity
 * (dangling edges, duplicate ids) is `validateDiagramSpec`'s job, shared with every runtime. */
export const diagramSpecSchema: z.ZodType<DiagramSpec> = z.object({
  direction: z.enum(['right', 'down']).optional(),
  nodes: z.array(nodeSchema),
  edges: z.array(edgeSchema),
}).strict();

/** What the `Diagram` catalog component accepts: the wire shape plus referential integrity, so an
 * edge naming a missing node is refused with the same specific message every runtime uses. */
export const diagramComponentPropsSchema = diagramSpecSchema.superRefine((spec, ctx) => {
  for (const issue of validateDiagramSpec({ spec })) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: issue.path.split('.'), message: issue.message });
  }
});

// Keep the first schema issue's location and explanation in the artifact diagnostic.
export function diagramArtifactSchemaMessage(issue: { path: readonly (string | number)[]; message?: string } | undefined): string {
  const path = issue?.path.join('.') ?? '';
  return `The diagram artifact does not match a DiagramSpec${path ? ` at "${path}"` : ''}: ${issue?.message ?? 'invalid'}`;
}
