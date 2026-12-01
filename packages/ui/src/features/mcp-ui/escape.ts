/**
 * Serializes a value as a JS literal safe to embed in an inline `<script>`.
 *
 * `JSON.stringify` alone is not enough for three reasons a real surface hits:
 * - a literal `</script` anywhere in the value closes the script element early, so every `<` is
 *   escaped to `<` (which also defuses `<!--`, the other sequence the HTML parser treats
 *   specially inside a script element);
 * - U+2028 / U+2029 are legal in JSON but were not legal in JS string literals before ES2019, and
 *   a surface's script is parsed as a classic script by whatever engine the host embeds.
 *
 * Accepts any JSON-serializable value, not just strings, so a builder can inline a params object
 * with the same guarantees it gets for a label.
 *
 * @param value - Any JSON-serializable value. `undefined` (and anything else `JSON.stringify`
 * drops) serializes to the literal `undefined`, which is valid JS in expression position.
 * @returns A JS literal.
 * @complexity O(n) in the serialized length.
 */
export function escapeJsValue({ value }: { value: unknown }, _optional: Record<string, never> = {}): string {
  const json = JSON.stringify(value);
  if (json === undefined) return 'undefined';
  return json
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}
