import type { z } from 'zod/v3';
import { canvasChildSlot } from './child-slots.js';
import type { CanvasCatalog, CanvasDocument, CanvasNode } from './document.js';
import { propsJsonSchema } from './json-schema.js';

export interface CanvasPropsSchema {
  /** JSON Schema of the component's props. */
  readonly schema: Readonly<Record<string, unknown>>;
  /** Child slot keys. The page tree owns them, so settings editors leave them out. */
  readonly hidden: readonly string[];
}

export interface CanvasPropsProblem {
  readonly path: readonly (string | number)[];
  readonly message: string;
  readonly code: string;
}

export function canvasPropsSchema({ catalog, component }: { catalog: CanvasCatalog; component: string }): CanvasPropsSchema | undefined {
  const spec = catalog.runtime.components.get(component);
  if (!spec) return undefined;
  // The protocol base supplies Zod 3 schemas; host manifests may supply either major to the injected builder.
  const schema = propsJsonSchema({ schema: spec.propsSchema });
  return { schema, hidden: canvasChildSlot({ catalog, component })?.keys ?? [] };
}

/** What the catalog's own parse says about these props, including rules JSON Schema cannot express. */
export function canvasPropsProblems({ catalog, document, node, props }: {
  catalog: CanvasCatalog; document: CanvasDocument; node: CanvasNode; props: Readonly<Record<string, unknown>>;
}): readonly CanvasPropsProblem[] {
  const spec = catalog.runtime.components.get(node.component);
  if (!spec) return [];
  const slot = canvasChildSlot({ catalog, component: node.component });
  const children = (node.children ?? []).flatMap(id => document.nodes.filter(item => item.id === id));
  const result = spec.propsSchema.safeParse({ ...props, ...slot?.encode(children) });
  if (result.success) return [];
  // Both majors report `path`, `message` and `code` on every issue.
  const issues = (result.error as z.ZodError).issues;
  return issues.filter(issue => !slot?.keys.includes(String(issue.path[0])))
    .map(({ path, message, code }) => ({ path, message, code }));
}
