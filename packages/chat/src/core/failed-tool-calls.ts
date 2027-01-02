/**
 * @module failed-tool-calls
 * The one definition of a failed tool call, shared by the tool cards, the collapsed tool line and
 * the reply's end line: a failure that a later call retried successfully is not counted.
 */
import { isDiscoveryCall } from './run-activity.js';
import { deriveToolStatus, type ToolStatus } from './tools.js';
import { dedupeToolUsesById, foldDelegatedWrapperCalls, isDelegatedWrapperToolName } from './tool-events.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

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

/** The tool a row stands for: a delegated wrapper's inner tool id, else its name. O(1). */
export function toolIdentity({ row }: { row: ToolDisplayRow }): string {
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
 * How many of one turn's tool calls ended in an error. Each call counts once, by its final result,
 * and a failure later retried successfully under a new call id no longer counts. A delegated
 * wrapper and its canonical row are one call, so they are folded first. Discovery calls have no
 * card, so they are not counted.
 * @complexity That of {@link foldDelegatedWrapperCalls} plus O(n * r) result lookups.
 * @example failedToolCallCount({ events: message.events }); // 2
 */
export function failedToolCallCount({ events }: { events: AgentEvent[] | undefined }, _options: Record<string, never> = {}): number {
  const folded = foldDelegatedWrapperCalls({ events: dedupeToolUsesById({ events }) });
  const resultById = new Map<string, Extract<AgentEvent, { kind: 'tool_result' }>>();
  for (const event of folded) {
    if (event.kind === 'tool_result') resultById.set(event.toolUseId, event);
  }
  // Only a finished, successful reply shows this count. A call in it without a result is unconfirmed, not
  // complete, so it cannot count as the retry that cleared an earlier failure.
  const rows: ToolDisplayRow[] = folded.flatMap(event => event.kind !== 'tool_use' || isDiscoveryCall(event) ? []
    : [{ id: event.id, name: event.name, use: event,
      status: deriveToolStatus({ result: resultById.get(event.id), runStreaming: false }, { runSucceeded: true }) }]);
  const retried = retriedToolRowIds({ rows });
  return rows.filter(row => isFailedToolRow({ row }) && !retried.has(row.id)).length;
}
