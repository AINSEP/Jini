import { resolveArtifactManifest, type ArtifactRenderer } from '../registry.js';
/**
 * Markdown → sanitized HTML for artifact rendering. Verbatim port of
 * `apps/web/src/artifacts/markdown.ts` in the origin project — no
 * product-specific logic in the original, just table-pipe-escaping + a few HTML
 * post-processing passes (safe external links, table wrapper class,
 * alignment-attribute → CSS). See `archived provenance ledger`.
 */
import { micromark } from 'micromark';
import { gfm, gfmHtml } from 'micromark-extension-gfm';
import { escapeHtmlAttribute } from '../html-utils.js';
import { trimTrailingWhere } from '../../utils/trim-chars.js';
import { isSafeLinkHref, numericTextColumns, tableCellTitle } from '@jini-ai/core/text';

/** `layout: 'plain'` keeps the parser's own table, quote and code markup, for a surface with its own look. */
export function renderMarkdownToSafeHtml({ markdown }: { markdown: string }, { layout = 'document' }: { layout?: 'document' | 'plain' } = {}): string {
  const html = micromark(escapeTableCodePipes({ markdown }), {
    extensions: [gfm()],
    htmlExtensions: [gfmHtml()],
  });
  return finishLinks(layout === 'plain' ? html : postProcessMarkdownHtml(html));
}

function escapeTableCodePipes({ markdown }: { markdown: string }): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let inFence = false;
  let inTable = false;

  return lines
    .map((line, index) => {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        inTable = false;
        return line;
      }

      if (inFence) return line;

      const startsTable = isLikelyTableHeader(line) && isTableDelimiter(lines[index + 1] ?? '');
      if (startsTable) {
        inTable = true;
        return escapeCodeSpanPipes(line);
      }

      if (!inTable) return line;

      if (line.includes('|')) return escapeCodeSpanPipes(line);
      inTable = false;
      return line;
    })
    .join('\n');
}

function isLikelyTableHeader(line: string): boolean {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').includes('|');
}

function isTableDelimiter(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-') || !trimmed.includes('|')) return false;
  const cells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|');
  return cells.length > 1 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()));
}

function escapeCodeSpanPipes(line: string): string {
  if (!line.includes('|') || !line.includes('`')) return line;
  return line.replace(/`([^`|]*\|[^`]*)`/g, (_match, code: string) => `\`${code.replace(/\|/g, '\\|')}\``);
}

function postProcessMarkdownHtml(html: string): string {
  let out = html.trim();
  out = out.replace(/>\n+</g, '><');
  out = out.replace(/<pre><code([^>]*)>([\s\S]*?)\n<\/code><\/pre>/g, '<pre><code$1>$2</code></pre>');
  out = out.replace(/<blockquote><p>([\s\S]*?)<\/p><\/blockquote>/g, '<blockquote>$1</blockquote>');
  out = out.replace(/\salign="(left|center|right)"/g, ' style="text-align:$1"');
  out = out.replace(/<table>([\s\S]*?)<\/table>/g, (_match, inner: string) => (
    '<div class="md-table-wrap jini-ui-data-table-frame"><div class="jini-ui-data-table-scroll">'
    + `<table class="md-table jini-ui-data-table">${decorateTableCells(inner)}</table></div></div>`
  ));
  return out;
}

/** Drop links the shared rule refuses, and open the others, except in-page ones, in a new tab. */
function finishLinks(html: string): string {
  return html.replace(/<a href="([^"]*)"( title="[^"]*")?>([\s\S]*?)<\/a>/g, (_match, rawHref: string, title: string | undefined, body: string) => {
    const href = normalizeSafeHref(rawHref);
    if (!href) return body;
    const safeHref = escapeHtmlAttribute({ value: href });
    const rel = safeHref.startsWith('#') ? '' : ' rel="noreferrer noopener" target="_blank"';
    return `<a href="${safeHref}"${title ?? ''}${rel}>${body}</a>`;
  });
}

const TABLE_ROW = /<tr>([\s\S]*?)<\/tr>/g;
const TABLE_CELL = /<(t[hd])((?:\s[^>]*)?)>([\s\S]*?)<\/\1>/g;

/** Visible text of a cell's HTML, entities decoded, for the numeric test and the `title`. */
function cellText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, '')).trim();
}

/**
 * Dashboard-table markup for one GFM table's rows: numeric columns (every non-empty body cell a
 * written number, see `numericTextColumns`) get `data-numeric="true"` for right alignment and
 * tabular numbers, and keep the author's text exactly. Text cells wrap their content in the
 * truncating span and carry the full text as `title` when it is long.
 */
function decorateTableCells(inner: string): string {
  const rows = [...inner.matchAll(TABLE_ROW)].map(([, row = '']) => [...row.matchAll(TABLE_CELL)].map(([, tag, , body = '']) => ({ tag, text: cellText(body) })));
  const bodyRows = rows.filter((cells) => cells.some(({ tag }) => tag === 'td')).map((cells) => cells.map(({ text }) => text));
  const numeric = numericTextColumns({ rows: bodyRows, columnCount: Math.max(0, ...rows.map((cells) => cells.length)) });
  return inner.replace(TABLE_ROW, (_row, row: string) => {
    let column = 0;
    const cells = row.replace(TABLE_CELL, (_cell, tag: string, attrs: string, body: string) => {
      const isNumeric = numeric.has(column);
      column += 1;
      if (isNumeric) return `<${tag}${attrs} data-numeric="true">${body}</${tag}>`;
      if (tag === 'th') return `<${tag}${attrs}>${body}</${tag}>`;
      const title = tableCellTitle(cellText(body));
      const titleAttr = title === undefined ? '' : ` title="${escapeHtmlAttribute({ value: title })}"`;
      return `<${tag}${attrs}${titleAttr}><span class="jini-ui-data-table-cell-text">${body}</span></${tag}>`;
    });
    return `<tr>${cells}</tr>`;
  });
}

function decodeEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function normalizeSafeHref(href: string): string | null {
  const decoded = decodeHref(href);
  const stripped = trimTrailingWhere({ value: decoded, isTrimmed: (char) => /[!"')}\],.;:\s]/.test(char) });
  return isSafeLinkHref({ href: stripped }, { relative: true }) ? stripped : null;
}

function decodeHref(href: string): string {
  const htmlDecoded = href
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
  try {
    return decodeURIComponent(htmlDecoded);
  } catch {
    return htmlDecoded;
  }
}

export const MarkdownRenderer: ArtifactRenderer = {
  id: 'markdown',
  supportsStreaming: true,
  renderPartial: (markdown) => renderMarkdownToSafeHtml({ markdown }),
  canRender: ({ file }) => {
    const manifest = resolveArtifactManifest({ file: file });
    if (!manifest) return false;
    if (manifest.renderer === 'markdown' || manifest.kind === 'markdown-document') return true;
    return file.kind === 'text' && /\.md$/i.test(file.name);
  },
};
