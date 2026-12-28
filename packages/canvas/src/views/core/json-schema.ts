import { z as zod4 } from 'zod/v4';
import type { z as zod3 } from 'zod/v3';
import { zodToJsonSchema } from 'zod-to-json-schema';

/** A host's props schema, written with either Zod major. */
export type CanvasZodSchema = zod3.ZodTypeAny | zod4.ZodType;

function isZod4(schema: unknown): schema is zod4.core.$ZodType {
  return typeof schema === 'object' && schema !== null && '_zod' in schema;
}

/** Zod 4 spells "any integer" as the safe-integer range, which a form would offer as real limits. */
function dropSafeIntegerLimits({ jsonSchema }: { jsonSchema: Record<string, unknown> }): void {
  if (jsonSchema['minimum'] === Number.MIN_SAFE_INTEGER) delete jsonSchema['minimum'];
  if (jsonSchema['maximum'] === Number.MAX_SAFE_INTEGER) delete jsonSchema['maximum'];
}

/** JSON Schema of what a props schema accepts. `zod-to-json-schema` reads Zod 3 only, so Zod 4 uses its own converter. */
export function propsJsonSchema({ schema }: { schema: unknown }): Record<string, unknown> {
  if (isZod4(schema)) {
    return zod4.toJSONSchema(schema, {
      io: 'input', unrepresentable: 'any', override: dropSafeIntegerLimits,
    }) as Record<string, unknown>;
  }
  return zodToJsonSchema(schema as zod3.ZodTypeAny) as Record<string, unknown>;
}
