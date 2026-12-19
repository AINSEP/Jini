import { useT } from '../hooks/context.js';
import { closeLightboxDialog, openLightboxDialog } from './dialog-lifecycle.js';
/**
 * @module Markdown
 *
 * A pocket-sized markdown renderer for assistant chat message text. No
 * `dangerouslySetInnerHTML` — output is a tree of typed React elements, so
 * untrusted text can't smuggle markup through.
 *
 * DELIBERATE SUBSET, not a full port: OD's `runtime/markdown.tsx` (734
 * lines) additionally handles a code-comment directive syntax — reasonable
 * follow-up work, left out here since no host has a concrete requirement
 * for it yet. The shared copy button in each code toolbar gets only that
 * fence's source. This renderer also covers GFM pipe tables, ported from OD's
 * `runtime/markdown.tsx`
 * (`splitTableCells`/`parseTableAlignRow`/table block parsing and
 * rendering), including a wide-table pop-out (`TableBlock` below): a table
 * whose rendered width exceeds its own box gets an "Expand table" affordance
 * that reopens it full-size in a native `<dialog>`, mirroring the same
 * overflow-detection + `<dialog>` pattern one existing downstream admin host
 * already built for its own "Show in modal" affordance on other overflowing
 * content (a matched `useOverflowDetection` hook + native-`<dialog>` modal
 * pair) — kept as a *self-contained* copy here rather than an import, since
 * `@jini-ai/chat` cannot depend on a downstream host package, and every
 * other Jini host gets the same affordance this way. Everything else this
 * renderer covers:
 * ATX headings (`#`…`######`), fenced code blocks, ordered/unordered lists,
 * blockquotes, a horizontal rule, paragraphs, and inline `` `code` ``/
 * `**bold**`/`*italic*`/`[label](url)` links/bare autolinks — including inside table cells, via
 * the same `renderInline` pass every other block uses. TODO(follow-up): port
 * the code-comment directive syntax once a host needs it.
 */
import { Fragment, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { CopyMessageButton } from './CopyMessageButton.js';
import { renderInline } from './markdown-inline.js';
import { numericTextColumns, tableCellTitle } from '@jini-ai/core/text';
export { SAFE_LINK_HREF } from './markdown-inline.js';

export interface MarkdownProps {
  children: string;
}

type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;
type TableAlign = 'left' | 'right' | 'center' | null;

type Block =
  | { kind: 'p'; text: string }
  | { kind: 'h'; level: HeadingLevel; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; start: number; items: string[] }
  | { kind: 'bq'; text: string }
  | { kind: 'code'; lang: string | null; body: string }
  | { kind: 'table'; aligns: TableAlign[]; headers: string[]; rows: string[][] }
  | { kind: 'hr' };

export function Markdown({ children }: MarkdownProps) {
  const blocks = parseBlocks(children);
  return (
    <>
      {blocks.map((block, i) => (
        <Fragment key={i}>{renderBlock(block)}</Fragment>
      ))}
    </>
  );
}

// GFM pipe-table cell split, ported logic-for-logic from OD's
// `runtime/markdown.tsx`. Tokenizes rather than a naive `split('|')`
// so it can honor three cell-content rules without placeholder substitution:
// `\|` is a literal pipe inside a cell, a `|` inside a backtick code span is
// cell content rather than a column boundary, and a single optional leading
// `|` plus an unescaped trailing `|` are row terminators, not empty cells.
// Always returns at least one cell (an empty row yields `['']`).
const TABLE_ROW_LEAD = /^ *\|?/;
const TABLE_CELL_TOKEN = /\\\||`|\||[^`|\\]+|\\/g;

function splitTableCells(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (const token of line.replace(TABLE_ROW_LEAD, '').match(TABLE_CELL_TOKEN) ?? []) {
    if (token === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    if (token === '`') inCode = !inCode;
    cur += token === '\\|' ? '|' : token;
  }
  const tail = cur.trim();
  if (cells.length === 0 || tail !== '') cells.push(tail);
  return cells;
}

const TABLE_ALIGN_CELL = /^:?-+:?$/;
// Every cell `TABLE_ALIGN_CELL` accepts starts and ends with `:` or `-`, so its
// first + last character is always exactly one of these four keys.
const COLUMN_ALIGN = { '::': 'center', '-:': 'right', ':-': 'left', '--': null } as const;

// Recognizes a GFM alignment row (`| --- | :---: | ---: |`) and returns the
// per-column alignment, or `null` if `line` isn't one — used both to detect
// where a table starts and to read its column alignment.
function parseTableAlignRow(line: string): TableAlign[] | null {
  if (!line.includes('|')) return null;
  const cells = splitTableCells(line);
  if (!cells.every((cell) => TABLE_ALIGN_CELL.test(cell))) return null;
  return cells.map((cell) => COLUMN_ALIGN[`${cell[0]}${cell.at(-1)}` as keyof typeof COLUMN_ALIGN]);
}

// A table starts at `i` when `lines[i]` is a pipe-bearing header row
// immediately followed by a valid alignment row at `lines[i + 1]`.
function tableAlignmentAt({ lines, index }: { lines: string[]; index: number }): TableAlign[] | null {
  const separator = lines[index + 1];
  if (separator === undefined || !lines[index]!.includes('|')) return null;
  return parseTableAlignRow(separator);
}

// Collects the body rows following a table's header + alignment row —
// every subsequent non-blank, pipe-bearing line, matching OD's greedy
// table-body rule. Called only once `tableAlignmentAt` has confirmed `i`
// through `i + 1` are the header/alignment pair; returns the new cursor.
function collectTableRows(lines: string[], start: number): { rows: string[][]; next: number } {
  const rows: string[][] = [];
  let i = start;
  while (i < lines.length) {
    const row = lines[i]!;
    if (row.trim() === '' || !row.includes('|')) break;
    rows.push(splitTableCells(row));
    i++;
  }
  return { rows, next: i };
}

const ORDERED_ITEM = /^\s*\d+[.)]\s+/;
const FENCE = /^```/;
const HEADING = /^(#{1,6})\s+/;
const RULE = /^(-{3,}|\*{3,}|_{3,})\s*$/;
const QUOTE_LINE = /^>\s?/;
const BULLET_ITEM = /^\s*[-*]\s+/;

// Every `lines[i]` access in the block parsers below is guarded by an
// `i < lines.length` check (either `parseBlocks`' own loop condition or an
// inner `while`'s left-hand operand, short-circuited before the index is
// read) — `lines` is a `string[]` from `String.prototype.split`, which never
// contains `undefined` entries, so the index is always in range and always a
// string. The `?? ''`/non-null-assertion sites below are TS-only fallbacks
// for `noUncheckedIndexedAccess`-style indexing with no real runtime path;
// using `!` documents that instead of instrumenting an unreachable branch
// (same convention as `ToolCard.tsx`'s `baseName` comment).
type ParsedBlock = { block: Block; next: number };
type BlockParser = (lines: string[], i: number) => ParsedBlock | null;

function parseFence(lines: string[], i: number): ParsedBlock | null {
  const line = lines[i]!;
  if (!FENCE.test(line)) return null;
  const lang = line.slice(3).trim() || null;
  const body: string[] = [];
  let j = i + 1;
  while (j < lines.length && !FENCE.test(lines[j]!)) {
    body.push(lines[j]!);
    j += 1;
  }
  // `j + 1` skips the closing fence (or end of input if unterminated).
  return { block: { kind: 'code', lang, body: body.join('\n') }, next: j + 1 };
}

function parseHeading(lines: string[], i: number): ParsedBlock | null {
  const heading = HEADING.exec(lines[i]!);
  if (!heading) return null;
  const content = /^(.*)$/.exec(lines[i]!.slice(heading[0].length));
  if (!content) return null;
  // Both captures are mandatory in their respective patterns, so each successful match has a
  // defined group 1 — same dead-fallback reasoning as the `lines[i]` accesses above.
  return { block: { kind: 'h', level: heading[1]!.length as HeadingLevel, text: content[1]! }, next: i + 1 };
}

function parseRule(lines: string[], i: number): ParsedBlock | null {
  return RULE.test(lines[i]!) ? { block: { kind: 'hr' }, next: i + 1 } : null;
}

// Collects the run of consecutive lines matching `marker`, each with that
// marker stripped — the shape of blockquotes.
function collectMarked(lines: string[], start: number, marker: RegExp): { items: string[]; next: number } {
  const items: string[] = [];
  let i = start;
  while (i < lines.length && marker.test(lines[i]!)) {
    items.push(lines[i]!.replace(marker, ''));
    i += 1;
  }
  return { items, next: i };
}

function parseQuote(lines: string[], i: number): ParsedBlock | null {
  if (!QUOTE_LINE.test(lines[i]!)) return null;
  const { items, next } = collectMarked(lines, i, QUOTE_LINE);
  return { block: { kind: 'bq', text: items.join('\n') }, next };
}

// A list item runs on over the following lines until a blank line or another block starts
// (CommonMark's lazy continuation). Without it, a wrapped item such as "- **Grafana Cloud (instance
// ID +\n  token)**" split into an item and a paragraph, and both halves showed raw `**`.
function collectItem(lines: string[], i: number, marker: RegExp): { item: string; next: number } {
  let item = lines[i]!.replace(marker, '');
  let j = i + 1;
  while (j < lines.length && lines[j]!.trim() !== '' && !isBlockStart(lines, j)) {
    item += `\n${lines[j]!.trim()}`;
    j += 1;
  }
  return { item, next: j };
}

function parseBulletList(lines: string[], i: number): ParsedBlock | null {
  if (!BULLET_ITEM.test(lines[i]!)) return null;
  const items: string[] = [];
  let j = i;
  while (j < lines.length && BULLET_ITEM.test(lines[j]!)) {
    const { item, next } = collectItem(lines, j, BULLET_ITEM);
    items.push(item);
    j = next;
  }
  return { block: { kind: 'ul', items }, next: j };
}

function parseTable(lines: string[], i: number): ParsedBlock | null {
  const aligns = tableAlignmentAt({ lines, index: i });
  if (aligns === null) return null;
  const headers = splitTableCells(lines[i]!);
  const { rows, next } = collectTableRows(lines, i + 2);
  return { block: { kind: 'table', aligns, headers, rows }, next };
}

function parseOrderedList(lines: string[], i: number): ParsedBlock | null {
  const line = lines[i]!;
  if (!ORDERED_ITEM.test(line)) return null;
  const start = Number(/\d+/.exec(line)![0]);
  const items: string[] = [];
  let j = i;
  while (j < lines.length && ORDERED_ITEM.test(lines[j]!)) {
    const { item, next } = collectItem(lines, j, ORDERED_ITEM);
    items.push(item);
    j = nextLooseListLine(lines, next);
  }
  return { block: { kind: 'ol', start, items }, next: j };
}

// Tried in this order at each non-blank line; the first match wins, and a
// line none of them claims starts a paragraph.
const BLOCK_PARSERS: readonly BlockParser[] = [
  parseFence,
  parseHeading,
  parseRule,
  parseQuote,
  parseBulletList,
  parseTable,
  parseOrderedList,
];

function parseParagraph(lines: string[], i: number): ParsedBlock {
  const paragraph: string[] = [];
  let j = i;
  while (j < lines.length && lines[j]!.trim() !== '' && !isBlockStart(lines, j)) {
    paragraph.push(lines[j]!);
    j += 1;
  }
  return { block: { kind: 'p', text: paragraph.join('\n') }, next: j };
}

function parseBlockAt(lines: string[], i: number): ParsedBlock {
  for (const parse of BLOCK_PARSERS) {
    const parsed = parse(lines, i);
    if (parsed) return parsed;
  }
  return parseParagraph(lines, i);
}

function parseBlocks(input: string): Block[] {
  const lines = input.split(/\r?\n/);
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.trim() === '') {
      i += 1;
      continue;
    }
    const { block, next } = parseBlockAt(lines, i);
    blocks.push(block);
    i = next;
  }
  return blocks;
}

/**
 * A "loose" numbered list puts a blank line between items ("1. a\n\n2. b").
 * Skip those blank lines when the next non-blank line is another numbered
 * item, so the items stay in ONE `<ol>` (numbered 1..n) instead of n lists
 * that each show "1.". Otherwise return `i` unchanged and the list ends.
 */
function nextLooseListLine(lines: string[], i: number): number {
  let j = i;
  while (j < lines.length && lines[j]!.trim() === '') j += 1;
  return j > i && j < lines.length && ORDERED_ITEM.test(lines[j]!) ? j : i;
}

function isBlockStart(lines: string[], i: number): boolean {
  const line = lines[i]!;
  const simpleBlock = [FENCE, HEADING, RULE, QUOTE_LINE, BULLET_ITEM, ORDERED_ITEM].some(pattern => pattern.test(line));
  return simpleBlock || tableAlignmentAt({ lines, index: i }) !== null;
}

function renderBlock(block: Block): ReactNode {
  switch (block.kind) {
    case 'h': {
      const Tag = `h${block.level}` as const;
      return <Tag>{renderInline(block.text)}</Tag>;
    }
    case 'p':
      return <p>{renderInline(block.text)}</p>;
    case 'ul':
      return (
        <ul>
          {block.items.map((item, i) => (
            <li key={i}>{renderInline(item)}</li>
          ))}
        </ul>
      );
    case 'ol':
      return (
        <ol start={block.start === 1 ? undefined : block.start}>
          {block.items.map((item, i) => (
            <li key={i}>{renderInline(item)}</li>
          ))}
        </ol>
      );
    case 'bq':
      return <blockquote>{renderInline(block.text)}</blockquote>;
    case 'code':
      return <CodeBlock lang={block.lang} body={block.body} />;
    case 'table':
      return <TableBlock aligns={block.aligns} headers={block.headers} rows={block.rows} />;
    case 'hr':
      return <hr />;
  }
  return undefined;
}

interface CodeBlockProps {
  lang: string | null;
  body: string;
}

// Fenced code block plus its copy affordance. The button
// sits in its own small toolbar row above the '<pre>', not overlaid on top of it: an overlay
// button would sit over whatever code happens to render at that corner, and '.jini-message-
// content pre' already carries its own horizontal scrollbar at the bottom of the element -- a
// separate row above avoids colliding with either.
function CodeBlock({ lang, body }: CodeBlockProps): ReactNode {
  return (
    <div className="jini-md-code-block">
      <div className="jini-md-code-toolbar">
        <CopyMessageButton variant="code" text={body} label="Copy code" />
      </div>
      <pre>
        <code data-lang={lang ?? undefined}>{body}</code>
      </pre>
    </div>
  );
}

interface TableBlockProps {
  aligns: TableAlign[];
  headers: string[];
  rows: string[][];
}

// A cell's visible text with inline markdown removed (`**bold**`, `` `code` ``, `[label](url)`), used
// only to decide whether a column is numeric and to fill a truncated cell's `title`. The cell itself
// still renders the author's markdown untouched.
function plainCellText(cell: string): string {
  return cell
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|\*|`/g, '')
    .trim();
}

// Renders the `<table>` element itself — shared between the inline (possibly
// scroll-clipped) copy and the pop-out modal's full-size copy, so the two
// never drift. Each cell goes through the same `renderInline` pass every
// other block uses, so `**bold**`/`` `code` ``/links inside a cell render as
// markup rather than literal text. It uses the shared dashboard-table classes from
// @jini-ai/ui (embedded in CHAT_PANE_STYLES): a column whose every non-empty body cell is a
// written number is marked `data-numeric` (right-aligned tabular figures, the author's text kept
// exactly); other body cells truncate inside a span and carry their full text as `title` when long.
// An explicit GFM alignment still wins over the numeric default.
function renderTableElement({ aligns, headers, rows }: TableBlockProps): ReactNode {
  const cellStyle = (idx: number): { textAlign: 'left' | 'right' | 'center' } | undefined => {
    const align = aligns[idx];
    return align ? { textAlign: align } : undefined;
  };
  const numeric = numericTextColumns({
    rows: rows.map((row) => headers.map((_, idx) => plainCellText(row[idx] ?? ''))),
    columnCount: headers.length,
  });
  const numericAttr = (idx: number): 'true' | undefined => (numeric.has(idx) ? 'true' : undefined);
  return (
    <table className="jini-md-table jini-ui-data-table">
      <thead>
        <tr>
          {headers.map((cell, idx) => (
            <th key={idx} style={cellStyle(idx)} data-numeric={numericAttr(idx)}>{renderInline(cell)}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, rowIndex) => (
          <tr key={rowIndex}>
            {headers.map((_, cellIndex) => {
              const cell = row[cellIndex] ?? '';
              if (numeric.has(cellIndex)) {
                return <td key={cellIndex} style={cellStyle(cellIndex)} data-numeric="true">{renderInline(cell)}</td>;
              }
              return (
                <td key={cellIndex} style={cellStyle(cellIndex)} title={tableCellTitle(plainCellText(cell))}>
                  <span className="jini-ui-data-table-cell-text">{renderInline(cell)}</span>
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// Overflow check for the table wrap below: a narrower copy of the downstream
// host's own overflow-detection hook (see this file's own module doc), same
// `ResizeObserver` + mount-time-check shape, not an import of it, since this
// package cannot depend on a downstream host's app code. Both axes count: the
// shared dashboard-table scroll box caps a long table's height
// (--jini-ui-table-max-height), so a 40-row table overflows vertically too.
const TABLE_OVERFLOW_SLACK_PX = 1;

function useTableOverflow(): { wrapRef: RefObject<HTMLDivElement | null>; isOverflowing: boolean } {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [isOverflowing, setIsOverflowing] = useState(false);

  useEffect(() => {
    // The wrap div renders unconditionally, so its ref is attached by the time this effect runs.
    const el = wrapRef.current!;
    if (typeof ResizeObserver !== 'function') return undefined;
    const check = () => setIsOverflowing(
      el.scrollWidth > el.clientWidth + TABLE_OVERFLOW_SLACK_PX || el.scrollHeight > el.clientHeight + TABLE_OVERFLOW_SLACK_PX,
    );
    const observer = new ResizeObserver(check);
    observer.observe(el);
    check();
    return () => observer.disconnect();
  }, []);

  return { wrapRef, isOverflowing };
}

// Wide/long-table pop-out: the inline table always renders (scroll-clipped by its
// own `.jini-md-table-wrap` if wider or taller than its box), and once it
// genuinely overflows its own box an "Expand table" button appears to reopen
// it full-size in a native `<dialog>` — same open/close/backdrop/Escape
// lifecycle as the downstream host's own overflow-modal component (see this
// file's own module doc), kept self-contained here for the same reason
// `useTableOverflow` above is: no downstream-host dependency, and every
// Jini host gets the affordance.
function TableBlock({ useTableOverflowHook = useTableOverflow, useTHook = useT, ...props }: TableBlockProps & {
  useTableOverflowHook?: typeof useTableOverflow; useTHook?: typeof useT;
}): ReactNode {
  const t = useTHook();
  const { wrapRef, isOverflowing } = useTableOverflowHook();
  const [expanded, setExpanded] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    // The `<dialog>` renders unconditionally, so its ref is attached by the time this effect runs.
    const dialog = dialogRef.current!;
    if (expanded) openLightboxDialog(dialog);
    else closeLightboxDialog(dialog);
  }, [expanded]);

  return (
    <div className="jini-md-table-block">
      <div className="jini-ui-data-table-frame">
        <div className="jini-md-table-wrap jini-ui-data-table-scroll" ref={wrapRef}>
          {renderTableElement(props)}
        </div>
      </div>
      {isOverflowing ? (
        <button type="button" className="jini-md-table-expand" onClick={() => setExpanded(true)}>
          {t('Expand table')}
        </button>
      ) : null}
      <dialog
        ref={dialogRef}
        className="jini-md-table-modal"
        onCancel={(e) => {
          e.preventDefault();
          setExpanded(false);
        }}
        onClick={(e) => {
          if (e.target === dialogRef.current) setExpanded(false);
        }}
      >
        <button type="button" className="jini-md-table-modal-close" onClick={() => setExpanded(false)} aria-label={t('Close')}>
          ×
        </button>
        <div className="jini-md-table-modal-body">
          {expanded ? (
            <div className="jini-ui-data-table-frame">
              <div className="jini-ui-data-table-scroll">{renderTableElement(props)}</div>
            </div>
          ) : null}
        </div>
      </dialog>
    </div>
  );
}
