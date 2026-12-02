/** @module agent-protocol/acp/json
 * Pure JSON value-extraction and text-traversal helpers for the ACP layer,
 * plus the ACP timeout environment resolver. Has no side effects and
 * performs no I/O; depends only on acp/types and acp/constants.
 * Consumed by acp/rpc.ts, acp/session.ts, acp/models.ts, and acp/updates.ts.
 */
import type { UnknownRecord } from './types.js';
import { MAX_TIMEOUT_MS } from './constants.js';

/** Timeout environment key shared by every ACP probe. */
export const DEFAULT_ACP_TIMEOUT_ENV_VAR = 'AGENT_RUNTIME_ACP_TIMEOUT_MS';

/**
 * Resolves the effective ACP timeout from an environment variable, falling
 * back to `fallbackMs` when the variable is absent, blank, or non-finite. Clamps the
 * result to `[0, MAX_TIMEOUT_MS]`.
 *
 * @param env - The process environment object to read the timeout var from.
 * @param fallbackMs - The default timeout to use when the env var is unset.
 * @returns The resolved timeout in milliseconds.
 */
export function resolveAcpTimeoutMs(
  { env, fallbackMs }: { env: NodeJS.ProcessEnv; fallbackMs: number }, { envVarName = DEFAULT_ACP_TIMEOUT_ENV_VAR }: { envVarName?: string | undefined } = {},
): number {
  const value = env[envVarName];
  if (!value?.trim()) return fallbackMs;
  const raw = Number(value);
  if (!Number.isFinite(raw)) return fallbackMs;
  return Math.min(MAX_TIMEOUT_MS, Math.max(0, Math.floor(raw)));
}
/**
 * Coerces an unknown value to a `UnknownRecord` if it is a non-null, non-array
 * plain object, or returns `null` otherwise. The primary guard used throughout
 * the ACP layer before accessing named properties on parsed JSON frames.
 *
 * @param value - Any value from a JSON parse result.
 * @returns The value cast as `UnknownRecord`, or `null` when the cast is unsafe.
 */
export function asObject({ value }: { value: unknown }, _optional: Record<string, never> = {}): UnknownRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as UnknownRecord : null;
}
/**
 * Recursively traverses an ACP update value up to 4 levels deep and returns
 * the first non-empty string found, checking common text-bearing keys in order:
 * `text`, `delta`, `content`, `message`, `output`, `answer`, `value`, `body`,
 * `parts`, `choices`. Handles string scalars, flat arrays, and nested objects.
 *
 * Used as the extraction primitive by `extractAcpUpdateText`.
 *
 * @param value - A value from a parsed ACP session update.
 * @param depth - Current recursion depth (max 4); callers omit this.
 * @returns The first non-empty string found, or `null` when none is present.
 */
export function extractAcpTextValue({ value }: { value: unknown }, { depth = 0 }: { depth?: number | undefined } = {}): string | null {
  if (depth > 4) return null;
  if (typeof value === 'string') return value.length > 0 ? value : null;
  if (Array.isArray(value)) return joinAcpArrayText({ items: value, depth });
  const obj = asObject({ value });
  if (!obj) return null;
  return firstAcpKeyText({ obj, keys: NESTED_TEXT_KEYS, depth: depth + 1 });
}
const TEXT_FALLBACK_KEYS = ['message', 'output', 'answer', 'value', 'body', 'parts', 'choices'] as const;
/** Nested values prefer text; update envelopes prefer content. */
const NESTED_TEXT_KEYS = ['text', 'delta', 'content', ...TEXT_FALLBACK_KEYS] as const;
const UPDATE_TEXT_KEYS = ['content', 'text', 'delta', ...TEXT_FALLBACK_KEYS] as const;
/** Concatenates the non-empty text of every array item (one level deeper),
 * or `null` when the joined text is empty. */
function joinAcpArrayText({ items, depth }: { items: unknown[]; depth: number }): string | null {
  const text = items
    .map((item) => extractAcpTextValue({ value: item }, { depth: depth + 1 }))
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join('');
  return text.length > 0 ? text : null;
}
/** Returns the first non-empty text found under `keys` of `obj`, traversing
 * each value at `depth`. */
function firstAcpKeyText({
  obj,
  keys,
  depth,
}: {
  obj: UnknownRecord;
  keys: readonly string[];
  depth: number;
}): string | null {
  for (const key of keys) {
    const text = extractAcpTextValue({ value: obj[key] }, { depth });
    if (text) return text;
  }
  return null;
}
/**
 * Extracts the first non-empty text string from the top-level properties of a
 * parsed ACP session update object. Checks the same key list as
 * `extractAcpTextValue` but at only one level of depth (the update object
 * itself), delegating deep traversal to that helper.
 *
 * @param update - A parsed ACP `session/update` params object.
 * @returns The first non-empty text string, or `null` when none is present.
 */
export function extractAcpUpdateText({ update }: { update: UnknownRecord }, _optional: Record<string, never> = {}): string | null {
  return firstAcpKeyText({ obj: update, keys: UPDATE_TEXT_KEYS, depth: 0 });
}

export function acpValueKind({ value }: { value: unknown }, _optional: Record<string, never> = {}): string {
  if (Array.isArray(value)) return 'array';
  if (value === null) return 'null';
  return typeof value;
}
/**
 * Returns a sorted array of own string keys from `value` if it is a
 * `UnknownRecord`, or an empty array otherwise. Used to snapshot object
 * structure for diagnostic payloads without risking a throw.
 *
 * @param value - Any value from a parsed ACP update object.
 */
export function objectKeys({ value }: { value: unknown }, _optional: Record<string, never> = {}): string[] {
  const obj = asObject({ value });
  return obj ? Object.keys(obj).sort() : [];
}
