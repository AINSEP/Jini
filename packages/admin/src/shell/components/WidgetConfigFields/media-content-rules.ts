import { parseMediaHtmlAttributes, type EmbedPolicyPort } from "../../../media/index.js";

/**
 * @file Pure rules behind `MediaContentEditor` — the two-tab ("Media" / "Raw HTML") editor for a
 * `media` widget's config, a `gallery` widget's config (Gallery is a compatibility alias over the
 * same Jini resolver), and a `widgetEmbed` node's per-placement `content` override. The shapes are
 * the mediawidget server contract (`ADS-memory/.local-artifacts/codex/2026-10-10-16/w8-out/
 * mediawidget-CONTRACT.md`); the server's `parseGalleryConfig` stays the real validator — every
 * check here is UX guidance that mirrors it, never a second source of truth.
 *
 * No React and no I/O, so every branch is asserted directly (`media-content-rules.unit.test.ts`).
 */

export type { MediaSlugProblem } from "@jini-ai/cms/react/widgets/WidgetConfigFields/media-content-rules";

/** One editable `name = value` row of the HTML attributes section. */
export interface HtmlAttributeRow {
  name: string;
  value: string;
}

/** Same loose token shape as the media HTML-attribute tokenizer in `@jini-ai/cms/widgets/markers` (not exported
 *  there): `name`, or `name="value"` / `name='value'` / `name=value`. */
const ATTRIBUTE_TOKEN = /([^\s="']+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g;

/** Values are stored as typed; only a double quote inside a double-quoted value is escaped. */
function decodeAttributeValue({ value }: { value: string }, _options: Record<string, never> = {}): string {
  return value.replace(/&quot;/g, '"');
}

/** Quotes one value: double quotes, or single quotes when it holds `"` but no `'`, else `&quot;`. */
function quoteAttributeValue({ value }: { value: string }, _options: Record<string, never> = {}): string {
  if (!value.includes('"')) return `"${value}"`;
  if (!value.includes("'")) return `'${value}'`;
  return `"${value.replace(/"/g, "&quot;")}"`;
}

/**
 * Splits the stored `htmlAttributes` string into rows, keeping EVERY token — including ones the
 * renderer will drop — so the operator sees and can fix them. Text the tokenizer cannot read
 * (a stray quote) becomes one row with the fragment as its name, so nothing typed is lost.
 *
 * @complexity O(n) in the string length (one regex pass).
 */
export function htmlAttributesToRows({ text }: { text: string | undefined }, _options: Record<string, never> = {}): HtmlAttributeRow[] {
  const source = (text ?? "").trim();
  const rows: HtmlAttributeRow[] = [];
  ATTRIBUTE_TOKEN.lastIndex = 0;
  let consumed = 0;
  for (let match = ATTRIBUTE_TOKEN.exec(source); match !== null; match = ATTRIBUTE_TOKEN.exec(source)) {
    const skipped = source.slice(consumed, match.index).trim();
    if (skipped !== "") rows.push({ name: skipped, value: "" });
    consumed = match.index + match[0].length;
    // Group 1 always participates in a match; the fallback only satisfies indexed-access typing.
    rows.push({ name: match[1] ?? "", value: decodeAttributeValue({ value: match[2] ?? match[3] ?? match[4] ?? "" }) });
  }
  const trailing = source.slice(consumed).trim();
  if (trailing !== "") rows.push({ name: trailing, value: "" });
  return rows;
}

/**
 * Joins rows back into the stored string: `name="value"` (quoted per {@link quoteAttributeValue}), a bare `name` for an
 * empty value (a boolean attribute), rows without a name skipped. Inverse of
 * {@link htmlAttributesToRows} for every well-formed row list.
 *
 * @complexity O(total row text).
 */
export function rowsToHtmlAttributes({ rows }: { rows: readonly HtmlAttributeRow[] }, _optional: Record<string, never> = {}): string {
  return rows
    .filter((row) => row.name.trim() !== "")
    .map((row) => {
      const name = row.name.trim();
      return row.value === "" ? name : `${name}=${quoteAttributeValue({ value: row.value })}`;
    })
    .join(" ");
}

/** Whether the renderer's allowlist will drop this row (event handler, unsafe URL/style, a name
 *  off the list) — reuses the media attribute validator rather than a second allowlist. */
export function isDroppedAttributeRow({ row, policy }: { row: HtmlAttributeRow; policy: EmbedPolicyPort }, _optional: Record<string, never> = {}): boolean {
  if (row.name.trim() === "") return false;
  return parseMediaHtmlAttributes({ text: rowsToHtmlAttributes({ rows: [row] }), policy }).error !== null;
}

// Both published editors use the CMS rules; HTML attribute policy stays injected above.
export {
  mediaLayoutsFor, layoutUsesColumns,
  legacyImagesToItems, readMediaContent, toMediaConfig, hasModeContent,
  viewedMediaContent, switchMediaContentMode, inactiveTabWillBeDropped, moveMediaItem,
  slugCanShowEnd, isValidMediaSlug, mediaSlugProblem, appendMediaSlugs,
  mediaKindOf, mediaSnippetFor, insertAtSelection, lineCount,
} from "@jini-ai/cms/react/widgets/WidgetConfigFields/media-content-rules";
