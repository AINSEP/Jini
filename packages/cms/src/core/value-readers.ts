import type { JsonObject, JsonValue } from "@jini-ai/core/primitives";

/** Defensive JSON readers shared by navigation and the public template renderer.
 * Templates are untrusted data: accept exact JSON shapes without coercion. */
export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function str({ value }: { value: JsonValue | undefined }, { fallback = "" }: { fallback?: string } = {}): string {
  return typeof value === "string" ? value : fallback;
}

export function arr({ value }: { value: JsonValue | undefined }, _optional = {}): JsonValue[] {
  return Array.isArray(value) ? value : [];
}

export function obj({ value }: { value: JsonValue | undefined }, _optional = {}): JsonObject | undefined {
  return isObject(value) ? value : undefined;
}

/** Reads a collection entry's `ext.site` field without coercion; missing envelope levels yield
 * `undefined`. Shared by memory queries, public rendering and widgets. @complexity O(1). */
export function siteFieldValue(
  { row, field }: { row: { fieldsJson: unknown }; field: string },
  _optional: Record<string, never> = {},
): unknown {
  const fields = row.fieldsJson as { ext?: { site?: Record<string, unknown> } } | null | undefined;
  return fields?.ext?.site?.[field];
}

/** Template values are untrusted data: arrays and null are not object property bags. */
export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
