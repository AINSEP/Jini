/** @file Download-only HTML transforms for the backup/share static copy: backend forms are disabled and document bases rebased. */
import type { DownloadHtmlSourceEdits, Edit, Element } from "../../core/static-form-edits.js";

export { downloadForms, withoutExportPrefix } from "../../core/static-form-edits.js";
export type { DownloadHtmlSourceEdits, Edit, Element, HtmlAncestor, SourceRange } from "../../core/static-form-edits.js";

type WithEdits = { sourceEdits: DownloadHtmlSourceEdits };

/** Rebase refresh targets and drop base elements so download links resolve from their own file.
 * @param required HTML and the download owner's URL mapping.
 * @returns HTML with parser-located edits; theme scripts and surrounding formatting stay intact.
 * @complexity O(HTML bytes + edits log edits), no I/O.
 * @example downloadDocumentBase({ html, rewrite: url => url, sourceEdits });
 */
export function downloadDocumentBase({ html, rewrite, sourceEdits }: { html: string; rewrite: (url: string) => string } & WithEdits, _options = {}): string {
  const edits: Edit[] = [];
  for (const node of sourceEdits.elements({ html })) {
    if (node.tagName === "base" && node.sourceCodeLocation) edits.push({ ...node.sourceCodeLocation, text: "" });
    const edit = refreshEdit({ node, rewrite, sourceEdits });
    if (edit) edits.push(edit);
  }
  return sourceEdits.editedHtml({ html, edits });
}

/** Refresh content is a delay plus one URL; HTML structure and quoting remain parser-owned. */
function refreshEdit({ node, rewrite, sourceEdits }: { node: Element; rewrite: (url: string) => string } & WithEdits, _options = {}): Edit | undefined {
  if (node.tagName !== "meta" || sourceEdits.attribute({ node, name: "http-equiv" })?.toLowerCase() !== "refresh") return undefined;
  const location = node.sourceCodeLocation?.attrs?.content;
  const content = refreshContent({ content: sourceEdits.attribute({ node, name: "content" }) ?? "", rewrite });
  if (!location || content === undefined) return undefined;
  return { ...location, text: `content="${sourceEdits.escapeHtml({ text: content })}"` };
}

/** Split the refresh value at its delimiters without overlapping whitespace runs or HTML matching. */
function refreshContent({ content, rewrite }: { content: string; rewrite: (url: string) => string }, _options = {}): string | undefined {
  const match = /^([^;]*;[^=]*=)([\s\S]*)$/.exec(content);
  if (!match) return undefined;
  if (!/;\s*url\s*=$/i.test(match[1]!)) return undefined;
  const url = match[2]!.trim().replace(/^["']|["']$/g, "");
  return match[1] + rewrite(url);
}
