import { DEFAULT_ACCENT_COLOR } from './constants.js';

/**
 * Validate and lowercase a `#rrggbb` accent color string.
 *
 * @param value - Candidate accent color, typically from persisted config.
 * @returns The lowercased 6-digit hex string, or `null` if `value` is not a
 *   string or does not match `#rrggbb`.
 * @complexity O(1).
 */
export function normalizeAccentColor({ value }: { value: unknown }): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : null;
}

/** `normalizeAccentColor({ value }) ?? DEFAULT_ACCENT_COLOR` — always returns a
 *  usable color. */
export function resolveAccentColor({ value }: { value: unknown }): string {
  return normalizeAccentColor({ value }) ?? DEFAULT_ACCENT_COLOR;
}
