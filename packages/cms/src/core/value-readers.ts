import type { JsonObject, JsonValue } from "@jini-ai/core/primitives";
import type { MediaFocalPoint } from "@jini-ai/core/contracts/site/cms-media";

/** Defensive JSON readers shared by navigation and the public template renderer.
 * Templates are untrusted declarative data: accept exact JSON shapes without coercion
 * and never execute theme code when reading their props. */
export function str({ value }: { value: JsonValue | undefined }, { fallback = "" }: { fallback?: string } = {}): string {
  return typeof value === "string" ? value : fallback;
}

export function arr({ value }: { value: JsonValue | undefined }, _optional = {}): JsonValue[] {
  return Array.isArray(value) ? value : [];
}

/** Whether a template value is an object rather than an array or null. */
export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function isNormalizedCoordinate(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 1;
}

/** Shared template and storage reader for an image point measured from its top left. */
export function readMediaFocalPoint(value: unknown): MediaFocalPoint | undefined {
  // Hosts may load this field from an older or external store.
  if (!isObject(value)) return undefined;
  const { x, y } = value;
  return isNormalizedCoordinate(x) && isNormalizedCoordinate(y) ? { x, y } : undefined;
}
