import type { JsonObject, JsonValue } from "@jini-ai/core/primitives";

/** Defensive JSON readers shared by navigation and the public template renderer. */
export function str({ value }: { value: JsonValue | undefined }, { fallback = "" }: { fallback?: string } = {}): string {
  return typeof value === "string" ? value : fallback;
}

export function arr({ value }: { value: JsonValue | undefined }, _optional = {}): JsonValue[] {
  return Array.isArray(value) ? value : [];
}

export function obj({ value }: { value: JsonValue | undefined }, _optional = {}): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}
