import { orFallbackSync } from '@jini-ai/core/errors/idioms';
/**
 * Formats a tool result's text for a person to read. Tool results travel to the model as compact
 * JSON (`@jini-ai/mcp`'s `okResult` — indentation made nested results ~2.5× larger), so a view that
 * shows one re-indents it here, at render time. Only a JSON object or array is re-indented; any other
 * text (shell output, an error message, a bare JSON scalar, something that merely starts with `{`)
 * comes back unchanged.
 *
 * @param text - A `tool_result` event's flattened `content`.
 * @returns The value re-serialized with two-space indentation, or `text` as given.
 * @complexity O(n) in `text.length`.
 */
export function formatToolOutputForDisplay({ text }: { text: string }): string {
  const trimmed = text.trim();
  const first = trimmed[0];
  if (first !== '{' && first !== '[' && first !== '"') return text;
  return orFallbackSync({ work: () => {
    const parsed: unknown = JSON.parse(trimmed);
    const value = decodeToolJson(parsed);
    return typeof value === 'object' && value !== null ? prettyToolJson(value) : text;
  }, fallback: text, step: 'Format tool output for display' });
}

/** Decode only structured JSON, never strings such as "42" or ordinary CLI output. */
function decodeToolJson(value: unknown): unknown {
  if (typeof value !== 'string' || !/^\s*[{[]/.test(value)) return value;
  return orFallbackSync({ work: () => JSON.parse(value) as unknown, fallback: value, step: 'Read nested tool JSON' });
}

/** Expand one layer of encoded arguments or MCP text blocks. Bound repeated decoding
 * so recursively quoted input cannot trigger unbounded reparsing. */
export function prettyToolJson(value: unknown): string {
  const decoded = new WeakSet<object>();
  return JSON.stringify(value, function (this: object, _key, item: unknown) {
    const next = decoded.has(this) ? item : decodeToolJson(item);
    if (next && typeof next === 'object' && (next !== item || decoded.has(this))) decoded.add(next);
    return next;
  }, 2);
}
