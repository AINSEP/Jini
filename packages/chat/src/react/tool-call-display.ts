/**
 * @module tool-call-display
 *
 * How a transcript shows tool calls (owner, 2026-10-11 — Chat settings → Display):
 *
 * - `'show'`      — every tool card, where it happened. The layout every host had before this.
 * - `'collapsed'` — each turn's tool cards fold into ONE line ("Used 3 tools") that expands on
 *   click; while a tool runs the line names it instead ("Running Bash…").
 * - `'hidden'`    — recovered failures disappear with successful calls. Unrecovered failures stay
 *   behind one compact disclosure per reply: work that stopped must never vanish silently.
 *
 * Pure rules over `interleaveMessageBlocks`' output (or the flat row list when that refused), kept
 * out of `MessageRow.tsx` so every mode is testable without rendering.
 */
import type { ToolStatus } from '../core/index.js';
import { humanizeToolName, isDelegatedWrapperToolName } from '../core/index.js';
import type { MessageBlock } from './message-blocks.js';

export type ToolCallDisplay = 'show' | 'collapsed' | 'hidden';

/** The fields of a tool row these rules read — `ToolTimelineRow` satisfies it. */
export interface ToolDisplayRow {
  readonly id: string;
  readonly name: string;
  readonly status: ToolStatus;
  readonly use?: { readonly input: unknown; readonly retryOf?: string; readonly title?: string };
}

/**
 * Whether a row failed: the tool returned an error, or the run
 * ended without the tool ever answering (`deriveToolStatus` maps both to `'error'`).
 * @complexity O(1).
 */
export function isFailedToolRow({ row }: { row: Pick<ToolDisplayRow, 'status'> }): boolean {
  return row.status === 'error';
}

/** Prefer a stable id over editable slugs/paths; normalize input aliases within each kind.
 * @complexity O(target bytes), fixed field count; pure, absent coordinates return undefined.
 */
function targetCoordinate({ input }: { input: Record<string, unknown> }, _options = {}): readonly unknown[] | undefined {
  const kinds = [
    ['id', ['postId', 'post_id', 'pageId', 'page_id', 'entryId', 'entry_id', 'id']],
    ['slug', ['slug']],
    ['path', ['path', 'filePath', 'file_path']],
  ] as const;
  for (const [kind, fields] of kinds) {
    const field = fields.find(key => typeof input[key] === 'number' || (typeof input[key] === 'string' && input[key] !== ''));
    if (field !== undefined) return [kind, input[field]];
  }
  return undefined;
}

function toolInputRecord(input: unknown): Record<string, unknown> {
  return typeof input === 'object' && input !== null ? input as Record<string, unknown> : {};
}

/** Target coordinates only: corrected content must not prevent a retry from matching.
 * Wrapper identity and coordinates both come from its delegated input.
 * @complexity O(target bytes); the coordinate list is fixed. Pure, with no input mutation.
 */
function retryIdentity({ row }: { row: ToolDisplayRow }, _options = {}): string {
  const record = toolInputRecord(row.use?.input);
  const delegated = isDelegatedWrapperToolName({ name: row.name });
  const name = toolIdentity({ row });
  const target = delegated ? record.input : record;
  return JSON.stringify([name, targetCoordinate({ input: toolInputRecord(target) })]);
}

function toolIdentity({ row }: { row: ToolDisplayRow }): string {
  const { toolId } = toolInputRecord(row.use?.input);
  return isDelegatedWrapperToolName({ name: row.name }) && typeof toolId === 'string' && toolId ? toolId : row.name;
}

/**
 * Ids of failed rows that a LATER successful call of the same tool and target retried (owner, 2026-10-31: a
 * red "HTTP 400 … page was NOT written" row and "· 2 failed" stayed on screen after the immediate
 * retry wrote the page). Those rows render as a neutral "Retried" and are not counted as failed;
 * a failure nothing later succeeded at stays red. Inputs without target coordinates match by
 * tool alone; a targetless success cannot clear a failure naming a target. Pass one turn's rows.
 * An explicit predecessor ID takes precedence over matching the tool and target.
 * @complexity O(n + target bytes) time and space.
 */
export function retriedToolRowIds({ rows }: { rows: readonly ToolDisplayRow[] }, _options = {}): ReadonlySet<string> {
  const succeededLater = new Set<string>();
  const replacedLater = new Set<string>();
  const retried = new Set<string>();
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!;
    const retryOf = row.use?.retryOf;
    // An explicit success can clear only its named predecessor, even if another call shares its target.
    if (row.status === 'complete') {
      if (retryOf) replacedLater.add(retryOf);
      else succeededLater.add(retryIdentity({ row }));
      continue;
    }
    if (isFailedToolRow({ row }) && (replacedLater.has(row.id) || succeededLater.has(retryIdentity({ row })))) {
      retried.add(row.id);
    }
  }
  return retried;
}

/**
 * Applies a display mode to an interleaved message.
 *
 * `'collapsed'` merges every `tools` block of one turn into the turn's FIRST `tools` block (its
 * position and key), so the turn shows a single fold-up line. A turn ends at a `reply-end` block —
 * the mid-run user message that starts the next reply — so a message holding several replies keeps
 * one line per reply. Keeping the first block's key keeps the line's open/closed state across
 * streaming updates, since later blocks append after it.
 *
 * `'hidden'` keeps unrecovered failures in one block per reply. Later assistant text or a successful
 * tool proves recovery; running tools and reasoning do not. An errored final reply keeps its failures.
 *
 * @param input.blocks - `interleaveMessageBlocks` output.
 * @param input.mode - The display mode.
 * @returns New blocks; the input is never mutated. `'show'` returns `blocks` itself.
 * @complexity O(n) in blocks + rows.
 */
export function applyToolCallDisplay<Row extends ToolDisplayRow>(
  { blocks, mode }: { blocks: readonly MessageBlock<Row>[]; mode: ToolCallDisplay },
  { runFailed = false }: { runFailed?: boolean } = {},
): readonly MessageBlock<Row>[] {
  if (mode === 'show') return blocks;
  return mode === 'hidden' ? hideToolCalls({ blocks, runFailed }) : collapseToolCalls({ blocks });
}

/**
 * Scan backwards so only later content in the SAME reply can prove recovery. Failures stay visible
 * while streaming until that evidence arrives. This is a display filter, never a deletion from the
 * durable events: see assistant-client/transport.ts's forensics rationale.
 * @complexity O(n) in blocks + rows, excluding the shared grouping pass.
 */
function hideToolCalls<Row extends ToolDisplayRow>({ blocks, runFailed }: {
  blocks: readonly MessageBlock<Row>[]; runFailed: boolean;
}): MessageBlock<Row>[] {
  const out: MessageBlock<Row>[] = [];
  const recovery = { recovered: false, replacedLater: new Set<string>() };
  let failedReply = runFailed;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i]!;
    if (block.kind === 'reply-end') {
      recovery.recovered = false;
      recovery.replacedLater.clear();
      failedReply = false;
    }
    if (block.kind === 'text' && block.text.trim()) recovery.recovered = true;
    if (block.kind !== 'tools') {
      out.push(block);
      continue;
    }
    const rows = unrecoveredRows({ rows: block.rows, recovery, runFailed: failedReply });
    if (rows.length > 0) out.push({ ...block, rows });
  }
  return collapseToolCalls({ blocks: out.reverse() });
}

/** `'collapsed'`: merges every `tools` block of a turn into the turn's first one (see above). */
function collapseToolCalls<Row extends ToolDisplayRow>({ blocks }: { blocks: readonly MessageBlock<Row>[] }): MessageBlock<Row>[] {
  const out: MessageBlock<Row>[] = [];
  let turnToolsIndex = -1;
  for (const block of blocks) {
    if (block.kind === 'reply-end') turnToolsIndex = -1;
    const first = turnToolsIndex === -1 ? undefined : out[turnToolsIndex];
    if (block.kind === 'tools' && first?.kind === 'tools') {
      out[turnToolsIndex] = { kind: 'tools', rows: [...first.rows, ...block.rows], key: first.key };
      continue;
    }
    if (block.kind === 'tools') turnToolsIndex = out.length;
    out.push(block);
  }
  return out;
}

type ToolDisplayOptions = { recovered?: boolean; runFailed?: boolean };

/**
 * Row-level recovery scan, also used by the flat fallback. Without trustworthy text ordering,
 * only later successful rows prove recovery. Other modes keep every row.
 * Disclosures can request groups without changing existing callers' flat row contract.
 * @complexity O(n) in rows.
 */
export function toolRowsForDisplay<Row extends ToolDisplayRow>(
  { rows, mode }: { rows: readonly Row[]; mode: ToolCallDisplay },
  options: ToolDisplayOptions & { groupConsecutive: true },
): readonly (readonly Row[])[];
export function toolRowsForDisplay<Row extends ToolDisplayRow>(
  { rows, mode }: { rows: readonly Row[]; mode: ToolCallDisplay },
  options?: ToolDisplayOptions,
): readonly Row[];
export function toolRowsForDisplay<Row extends ToolDisplayRow>(
  { rows, mode }: { rows: readonly Row[]; mode: ToolCallDisplay },
  { groupConsecutive = false, recovered = false, runFailed = false }: ToolDisplayOptions & { groupConsecutive?: boolean } = {},
): readonly Row[] | readonly (readonly Row[])[] {
  const visible = mode === 'hidden'
    ? unrecoveredRows({ rows, recovery: { recovered, replacedLater: new Set<string>() }, runFailed })
    : rows;
  return groupConsecutive ? groupToolRowsForDisplay({ rows: visible }) : visible;
}

type ToolRecovery = { recovered: boolean; replacedLater: Set<string> };

function unrecoveredRows<Row extends ToolDisplayRow>({ rows, recovery, runFailed }: {
  rows: readonly Row[];
  recovery: ToolRecovery;
  runFailed: boolean;
}): readonly Row[] {
  const failed: Row[] = [];
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!;
    if (isFailedToolRow({ row }) && keepFailure({ row, recovery, runFailed })) failed.push(row);
    if (row.status === 'complete') recordSuccess({ row, recovery });
  }
  return failed.reverse();
}

function keepFailure({ row, recovery, runFailed }: {
  row: ToolDisplayRow; recovery: ToolRecovery; runFailed: boolean;
}): boolean {
  // Explicit recovery is conclusive for that call, even when the reply later fails elsewhere.
  return !recovery.replacedLater.has(row.id) && (runFailed || !recovery.recovered);
}

function recordSuccess({ row, recovery }: { row: ToolDisplayRow; recovery: ToolRecovery }): void {
  const retryOf = row.use?.retryOf;
  // Preserve broad recovery for legacy successes that did not name a predecessor.
  if (retryOf) recovery.replacedLater.add(retryOf);
  else recovery.recovered = true;
}

/** Group neighboring calls by tool, keeping all original rows for inspection. */
function groupToolRowsForDisplay<Row extends ToolDisplayRow>({ rows }: { rows: readonly Row[] }): readonly (readonly Row[])[] {
  const groups: Row[][] = [];
  let previousIdentity: string | undefined;
  for (const row of rows) {
    const identity = toolIdentity({ row });
    const previous = groups.at(-1);
    if (previous && previousIdentity === identity) previous.push(row);
    else groups.push([row]);
    previousIdentity = identity;
  }
  return groups;
}

/** What a collapsed tool line says: the tool running now, or how many ran (and how many failed). */
export type ToolGroupSummary =
  | { readonly kind: 'running'; readonly name: string }
  | { readonly kind: 'done'; readonly count: number; readonly failed: number };

/**
 * Summarises one turn's tool rows. The LAST running row wins, so a line over several in-flight calls
 * names the newest one, matching what the run is doing now.
 * @complexity O(n) in rows.
 */
export function summarizeToolGroup({ rows }: { rows: readonly ToolDisplayRow[] }): ToolGroupSummary {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!;
    if (row.status === 'executing') return { kind: 'running', name: humanizeToolName({ name: row.name }, { input: row.use?.input, title: row.use?.title }) };
  }
  const retried = retriedToolRowIds({ rows });
  return { kind: 'done', count: rows.length, failed: rows.filter((row) => isFailedToolRow({ row }) && !retried.has(row.id)).length };
}

/**
 * The collapsed line's text. Each phrase is its own translation key (the English string is the key,
 * see `slots.ts`), with `{count}`/`{name}` filled by the translator.
 * @complexity O(1).
 */
export function toolGroupLabel(
  { summary, t }: { summary: ToolGroupSummary; t: (key: string, vars?: Record<string, string | number>) => string },
): string {
  if (summary.kind === 'running') return t('Running {name}…', { name: summary.name });
  const used = summary.count === 1 ? t('Used 1 tool') : t('Used {count} tools', { count: summary.count });
  return summary.failed > 0 ? `${used} · ${t('{count} failed', { count: summary.failed })}` : used;
}
