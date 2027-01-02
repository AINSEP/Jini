import { useMemo } from 'react';
import type { ChatMessage } from '../../core/messages.js';
import { outputLimitNotice, terminalMessageNotice } from '../../core/durable-projection.js';
import { failedToolCallCount } from '../../core/failed-tool-calls.js';
import { conversationUsage, type ChatUsageSummary } from '../../core/turn-usage.js';
import { formatUsageCost } from '../../core/usage-format.js';
import { useI18n } from '../hooks/context.js';

function usageStopReasonLabel(reason: string | undefined): string {
  const value = reason ?? '';
  if (/error|fail/i.test(value)) return 'Failed';
  if (/^(output_limit|max_tokens|max_output_tokens|length)$/i.test(value)) return 'Reply length limit reached';
  return /abort|interrupt|cancel|max_tool_turns|tool_use/i.test(value) ? 'Interrupted' : 'Done';
}

function terminalUsageLabel(message: ChatMessage | undefined): string | undefined {
  if (!message) return undefined;
  if (message.runStatus === 'failed') return 'Failed';
  if (message.runStatus === 'canceled') {
    return /stopped/i.test(terminalMessageNotice({ message }) ?? '') ? 'Stopped' : 'Canceled';
  }
  if (message.runStatus === 'succeeded' && outputLimitNotice(message.events) !== null) return 'Reply length limit reached';
  return undefined;
}

function completedTool(message: ChatMessage | undefined, usage: ChatUsageSummary): boolean {
  if (message?.runStatus !== 'succeeded' || usage.stopReason !== 'tool_use') return false;
  // A completed tool can leave its card visible. An open call still needs an answer.
  const call = message.events?.findLast(event => event.kind === 'tool_use');
  return !call || !!message.events?.some(event => event.kind === 'tool_result' && event.toolUseId === call.id);
}

/** A run's terminal state wins over its last model response; interrupted usage never claims success.
 * Missing lifecycle data keeps the legacy completed label. O(n) in terminal notice events. */
/* `awaitingAnswer` is read from the events, where an answered card can still look open. `approvalOpen` is
 * the host still taking an answer, so a completed tool does not settle it. */
export function usageEndLabel(
  { usage, message, awaitingAnswer = false, approvalOpen = false }: {
    usage: ChatUsageSummary; message?: ChatMessage | undefined; awaitingAnswer?: boolean | undefined; approvalOpen?: boolean | undefined;
  }, _options = {},
): string {
  const terminal = terminalUsageLabel(message);
  if (terminal) return terminal;
  if (approvalOpen) return 'Waiting for your answer';
  if (completedTool(message, usage)) return 'Done';
  return awaitingAnswer ? 'Waiting for your answer' : usageStopReasonLabel(usage.stopReason);
}

/** The words for the end line: a plain success that had failed tool calls says how many. Other
 * labels, and a reply line that is not the run's last (no `message`), stay as they are. */
export function toolErrorEndLabel(
  { label, message }: { label: string; message?: ChatMessage | undefined }, _options = {},
): { key: string; values?: Record<string, number> } {
  const count = label === 'Done' ? failedToolCallCount({ events: message?.events }) : 0;
  if (count === 0) return { key: label };
  return count === 1 ? { key: 'Finished with 1 tool error' } : { key: 'Finished with {count} tool errors', values: { count } };
}

/** A standalone row has one turn; MessageList supplies the full conversation projection. */
export function useMessageUsage({ message, summary }: { message: ChatMessage; summary?: ChatUsageSummary }, _optional = {}): ChatUsageSummary | undefined {
  return useMemo(() => summary ?? conversationUsage({ messages: [message] }).get(message.id), [message, summary]);
}

/** Which "Done" lines a message shows. Each finished reply gets its own line where it ends; the reply
 * still running gets none, so a stale line never sits above live work (owner, 2026-10-10). Per-reply
 * lines need the ordered block layout to know where a reply ends; the flat fallback keeps one
 * whole-message line under the message once the run is over. A row still streaming counts as running
 * even when its `runStatus` was never set, so the previous reply's line cannot slide down under the
 * live tool rows above "Running …" (owner bug, 2026-10-10). O(r) for r replies.
 * @example usageLayout({ usage, interleaved: true, runInProgress: true }).footer // undefined */
export function usageLayout(
  { usage, interleaved, runInProgress }: { usage: ChatUsageSummary | undefined; interleaved: boolean; runInProgress: boolean },
  { runStreaming = false }: { runStreaming?: boolean } = {},
): { footer: ChatUsageSummary | undefined; replies: readonly (ChatUsageSummary | undefined)[] } {
  const segments = interleaved ? usage?.segments : undefined;
  const last = segments ? segments.at(-1) : usage;
  return { footer: runInProgress || runStreaming ? undefined : last, replies: segments ? segments.slice(0, -1) : [] };
}

/** Whether the footer's "Done" line renders directly above the copy row: a finished turn with a
 * non-empty usage line and no notice between them. Rows get a modifier class from this so a host can
 * lay the two out on one line with a plain class selector — a `:has(> usage + actions)` selector made
 * every keystroke restyle the whole page in long chats (2026-10-11). O(1).
 * This describes the old layout only. The export is retained, but actions now render above usage without a row modifier.
 * @example usageLineMeetsActions({ footer: { kind: 'usage', costUsd: 0.1 }, terminalNotice: null, pending: false, runInProgress: false }) // true */
export function usageLineMeetsActions(
  { footer, terminalNotice, pending, runInProgress }: { footer: ChatUsageSummary | undefined; terminalNotice: string | null; pending: boolean; runInProgress: boolean },
  { showTotal = true }: { showTotal?: boolean } = {},
): boolean {
  if (footer === undefined) return false;
  const hasText = usageDuration({ durationMs: footer.durationMs }) !== undefined || footer.costUsd !== undefined || (showTotal && footer.totalCostUsd !== undefined);
  return hasText && !terminalNotice && !pending && !runInProgress;
}

/** Build footer display values outside JSX; token counts remain available in the tooltip and accessible footer label.
 * Each line carries the chat's running total as of that reply, "Done · 16s · $0.39 · total $3.95" (owner,
 * 2026-10-10: keep the total), unless it reads the same as the reply's own cost, as on the first turn.
 * Known totals remain visible when the current turn's cost is unknown. `showTotal: false` turns the total off. */
export function useUsageSummary({ usage }: { usage: ChatUsageSummary }, { showTotal = true, label = 'Done', labelValues }: { showTotal?: boolean; label?: string; labelValues?: Record<string, number> | undefined } = {}) {
  const { t, locale } = useI18n();
  const parts = [usageDuration({ durationMs: usage.durationMs }), usageCost({ usage }, { showTotal })]
    .filter((part): part is string => part !== undefined);
  const text = parts.join(' · ');
  const tokensKey = usage.includesEarlierTurns ? '{n} output tokens, including earlier replies' : '{n} output tokens';
  const title = usage.outputTokens === undefined ? undefined : t(tokensKey, { n: usage.outputTokens.toLocaleString(locale) });
  return { text, title, ariaLabel: title === undefined ? undefined : [t(label, labelValues), text, title].filter(Boolean).join(' · ') };
}

/** A message's time for a hover title, in the app's language; undefined when the message has none. */
export function messageTimeTitle({ at, locale }: { at: number | undefined; locale: string }): string | undefined {
  return at === undefined ? undefined : new Date(at).toLocaleString(locale);
}

function usageDuration({ durationMs }: { durationMs: number | undefined }, _options = {}): string | undefined {
  if (durationMs === undefined) return undefined;
  const seconds = Math.round(durationMs / 1000);
  if (seconds <= 0) return undefined;
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
}

function usageCost({ usage }: { usage: ChatUsageSummary }, { showTotal = true }: { showTotal?: boolean } = {}): string | undefined {
  const cost = usage.costUsd === undefined ? undefined : formatUsageCost({ costUsd: usage.costUsd });
  if (!showTotal || usage.totalCostUsd === undefined) return cost;
  // Different sub-cent amounts can still read as the same charge after rounding.
  const total = formatUsageCost({ costUsd: usage.totalCostUsd });
  if (total === cost) return cost;
  return cost === undefined ? `total ${total}` : `${cost} · total ${total}`;
}
