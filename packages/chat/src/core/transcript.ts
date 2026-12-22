import { fencedCodeRanges } from './util/markdown-context.js';
import { transcriptOmissionMarker } from './transcript-omission.js';
/**
 * @module transcript
 *
 * Pure transcript-assembly helpers: turning a `ChatMessage[]` history into
 * the flattened text a host sends to an agent as prior-turn context.
 *
 * Adapted from OD's `providers/daemon.ts` transcript section (see
 * archived provenance ledger). The OD original also owned SSE/fetch transport
 * (`streamViaDaemon`, `DaemonStreamHandlers`) — none of that is ported here;
 * only the pure string-assembly helpers. It also hard-coded OD's BYOK/
 * OpenCode agent-family policy and an `agent-browser`-tool-specific
 * context-warning heuristic; both are OD product policy, not generic
 * transcript assembly, so they are generalized into caller-supplied hooks
 * (or dropped) below — see archived provenance ledger for the full accounting.
 */
import { CONTEXT_CONTINUE_FIRST_TOKENS } from './continue-notices.js';
import { redactUserMessage, type UserTextRedactionOptions } from './user-text-redaction.js';
import type { ChatMessage } from './messages.js';
import type { PersistedArtifactFileRef } from './util/strip.js';
import { summarizeArtifactsForTranscript } from './util/strip.js';

const DEFAULT_MAX_TRANSCRIPT_MESSAGE_CHARS = 12_000;
const DEFAULT_LARGE_TOOL_RESULT_CHARS = 8_000;
const DEFAULT_HIGH_INPUT_TOKEN_WARNING_THRESHOLD = CONTEXT_CONTINUE_FIRST_TOKENS;

/** The most recent `user`-authored message's content, or `''` if there isn't one. */
export function latestUserPromptFromHistory({ history }: { history: ChatMessage[] }, options: UserTextRedactionOptions = {}): string {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const message = history[i];
    if (message?.role === 'user') return redactUserMessage({ message }, options).message.content;
  }
  return '';
}

function truncateForTranscript(content: string, maxChars: number): string {
  if (content.length <= maxChars) return content;
  const omitted = content.length - maxChars;
  return `${content.slice(0, maxChars)}\n\n[truncated ${omitted} chars from this prior message before sending it to the agent. Full content remains in persisted history.]`;
}

function escapeTranscriptRoleDelimiters(content: string): string {
  return content.replace(/^(## (?:user|assistant)[ \t]*)(\r?)$/gm, '\\$1$2');
}

/**
 * Build a short warning block when prior-run telemetry embedded in
 * `history`'s events suggests the next turn should keep its own output
 * compact (a previous run reported a very high input-token count, or
 * carries large persisted tool results that a fresh turn shouldn't replay
 * verbatim).
 * @complexity O(n) across all messages' events.
 */
function buildPriorRunContextWarning(history: ChatMessage[], largeToolResultChars: number, highInputTokenWarningThreshold: number): string | null {
  const { highestInputTokens, largeToolResults } = scanPriorRunTelemetry({ history, largeToolResultChars });
  const notes: string[] = [];
  if (highestInputTokens >= highInputTokenWarningThreshold) {
    notes.push(`a previous run reported ${highestInputTokens} input tokens`);
  }
  if (largeToolResults > 0) {
    notes.push(`${largeToolResults} large prior tool result${largeToolResults === 1 ? '' : 's'} exist only in persisted event history`);
  }
  if (notes.length === 0) return null;

  return ['## context warning', `Detected ${notes.join(', ')}.`, 'Keep this turn compact: summarize prior tool output, read large references from temp files, and quote only task-relevant lines.'].join('\n');
}

/** The highest reported input-token count and the number of oversized tool results across all events. */
function scanPriorRunTelemetry(
  { history, largeToolResultChars }: { history: ChatMessage[]; largeToolResultChars: number },
  _optional: {} = {},
): { highestInputTokens: number; largeToolResults: number } {
  let highestInputTokens = 0;
  let largeToolResults = 0;
  for (const event of history.flatMap((message) => message.events ?? [])) {
    if (event.kind === 'usage' && !event.includesEarlierTurns && typeof event.inputTokens === 'number') {
      highestInputTokens = Math.max(highestInputTokens, event.inputTokens);
    }
    if (event.kind === 'tool_result' && event.content.length > largeToolResultChars) {
      largeToolResults += 1;
    }
  }
  return { highestInputTokens, largeToolResults };
}

function scopeHistoryToAgent(
  { history, targetAgentId, isSameAgentFamily }: { history: ChatMessage[]; targetAgentId: string | undefined; isSameAgentFamily: (agentId: string, targetAgentId: string) => boolean },
  _options = {},
): ChatMessage[] {
  if (!targetAgentId) return history;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const message = history[i];
    if (message?.role === 'assistant' && message.agentId && !isSameAgentFamily(message.agentId, targetAgentId)) {
      return history.slice(i + 1);
    }
  }
  return history;
}

type QuestionFormTag = { name: string; start: number; end: number; closing: boolean };

/** Scan tag boundaries once, including malformed openers, without retrying an unterminated tag. */
function questionFormTags({ content }: { content: string }): QuestionFormTag[] {
  const matcher = /<(question-form|ask-question)\b|<\/(question-form|ask-question)>/g;
  const tags: QuestionFormTag[] = [];
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(content))) {
    const closing = match[2] !== undefined;
    const end = closing ? matcher.lastIndex : content.indexOf('>', matcher.lastIndex) + 1;
    if (!end) break;
    tags.push({ name: (match[1] ?? match[2])!, start: match.index, end, closing });
    matcher.lastIndex = end;
  }
  return tags;
}

/** Find matched form ranges in reverse source order without retrying unmatched openers.
 * Keep the first following close of the same name, matching the former non-greedy replacement.
 * Matching by name (formerly a `\1` backreference) means a `<question-form>…</ask-question>`
 * mismatch is never spliced.
 * @complexity O(n) time and space in content length; each tag and source character is scanned once.
 */
function questionFormRanges({ content }: { content: string }): Array<{ start: number; end: number }> {
  const tags = questionFormTags({ content });
  const nextClose = new Map<string, number>();
  const ranges: Array<{ start: number; end: number }> = [];
  for (let i = tags.length - 1; i >= 0; i--) {
    const tag = tags[i]!;
    if (tag.closing) nextClose.set(tag.name, tag.end);
    else {
      const end = nextClose.get(tag.name);
      if (end !== undefined) ranges.push({ start: tag.start, end });
    }
  }
  return ranges;
}

/**
 * Strip transcript-echo hazards from a prior assistant turn before it goes
 * back to the agent as history: an already-answered `<question-form>` /
 * `<ask-question>` block (and a fenced JSON schema echo of the same shape),
 * plus any `<artifact>` body CONFIRMED persisted to `persistedArtifactFiles`
 * (replaced with a one-line pointer to the on-disk file — see
 * {@link summarizeArtifactsForTranscript}).
 *
 * Leaving an answered form literal in the transcript causes a weak/plain
 * model to pattern-match it as a template and re-emit an identical form on
 * the user's next turn, looking like the clarification loop never breaks.
 *
 * User-authored content is never sanitized by this function — a user
 * legitimately quoting `<question-form>` markup must not be mangled; only
 * assistant turns should be passed in.
 *
 * @complexity O(n) in `content.length` (a small fixed number of regex
 *   passes) plus {@link summarizeArtifactsForTranscript}'s cost.
 */
export function sanitizePriorAssistantTurn({ content }: { content: string }, { persistedArtifactFiles = [] }: { persistedArtifactFiles?: (ReadonlyArray<PersistedArtifactFileRef>) | undefined } = {}): string {
  const chunks: string[] = [];
  let copiedTo = 0;
  for (const range of questionFormRanges({ content }).reverse()) {
    if (range.start < copiedTo) continue;
    chunks.push(content.slice(copiedTo, range.start), '[question-form was emitted here on a prior turn; the user already answered, see their reply below.]');
    copiedTo = range.end;
  }
  chunks.push(content.slice(copiedTo));
  let sanitized = chunks.join('');
  // Strip ```json (or plain ```) fenced blocks whose body matches the form
  // schema shape — `"questions": [` is the strongest tell. A generic JSON
  // snippet without that key is left intact.
  sanitized = stripEchoedFormFences({ content: sanitized });
  // Replace prior-turn `<artifact>` HTML with a one-line summary for
  // artifacts CONFIRMED persisted (see summarizeArtifactsForTranscript's own
  // doc for why an unconfirmed save is left verbatim).
  sanitized = summarizeArtifactsForTranscript({ content: sanitized, persistedFiles: persistedArtifactFiles });
  return sanitized;
}

export interface BuildTranscriptOptions extends UserTextRedactionOptions {
  /** Messages clipped by the caller before rendering, so the agent knows earlier context exists. */
  omittedEarlierMessages?: number;
  /**
   * Scope the transcript to messages from this agent's family onward,
   * dropping any older history from a different agent. Omit to include the
   * full history (no scoping).
   */
  targetAgentId?: string;
  /**
   * How to decide two agent ids belong to the "same family" for the
   * purposes of `targetAgentId` scoping (e.g. a host may route several
   * model ids through one shared agent identity). Defaults to exact-id
   * equality when omitted.
   */
  isSameAgentFamily?: (agentId: string, targetAgentId: string) => boolean;
  /**
   * Resolve the files a given message's artifacts were confirmed persisted
   * to, so their bodies can be summarized instead of replayed verbatim. A
   * host derives this from its own file-write bookkeeping — chat-core's
   * `ChatMessage` intentionally carries no `producedFiles`-shaped field.
   * Defaults to "nothing persisted" (no summarization).
   */
  resolvePersistedArtifactFiles?: (message: ChatMessage) => ReadonlyArray<PersistedArtifactFileRef>;
  /** Per-message character cap before truncation. @default 12000 */
  maxMessageChars?: number;
  /** `tool_result.content` length above which a result counts as "large" for the context warning. @default 8000 */
  largeToolResultChars?: number;
  /** `usage.inputTokens` above which the context warning fires. @default 200000 */
  highInputTokenWarningThreshold?: number;
}

/**
 * Flatten a conversation history into the `## role\n<content>` transcript
 * text sent to an agent as prior-turn context: scopes to the target agent
 * family (if requested), sanitizes each assistant turn, truncates
 * over-length messages, and prepends a compact-turn warning when prior-run
 * telemetry suggests one is warranted.
 *
 * @complexity O(n) in the total transcript character count — one pass to
 *   scope, one to sanitize/truncate/join each message, one to scan events
 *   for the warning.
 */
export function buildTranscript({ history }: { history: ChatMessage[] }, options: BuildTranscriptOptions = {}): string {
  const maxMessageChars = options.maxMessageChars ?? DEFAULT_MAX_TRANSCRIPT_MESSAGE_CHARS;
  const largeToolResultChars = options.largeToolResultChars ?? DEFAULT_LARGE_TOOL_RESULT_CHARS;
  const highInputTokenWarningThreshold = options.highInputTokenWarningThreshold ?? DEFAULT_HIGH_INPUT_TOKEN_WARNING_THRESHOLD;
  const isSameAgentFamily = options.isSameAgentFamily ?? ((agentId: string, targetAgentId: string) => agentId === targetAgentId);
  const resolvePersistedArtifactFiles = options.resolvePersistedArtifactFiles ?? (() => [] as ReadonlyArray<PersistedArtifactFileRef>);

  const scopedHistory = scopeHistoryToAgent({ history, targetAgentId: options.targetAgentId, isSameAgentFamily });
  const transcript = scopedHistory
    .map((m) => {
      const trimmed = redactUserMessage({ message: m }, options).message.content.trim();
      const sanitized = m.role === 'assistant' ? sanitizePriorAssistantTurn({ content: trimmed }, { persistedArtifactFiles: resolvePersistedArtifactFiles(m) }) : trimmed;
      return `## ${m.role}\n${escapeTranscriptRoleDelimiters(truncateForTranscript(sanitized, maxMessageChars))}`;
    })
    .join('\n\n');
  const warning = buildPriorRunContextWarning(scopedHistory, largeToolResultChars, highInputTokenWarningThreshold);
  const marker = transcriptOmissionMarker({ count: options.omittedEarlierMessages ?? 0 });
  return [warning, marker, transcript].filter(part => part !== null).join('\n\n');
}

function stripEchoedFormFences({ content }: { content: string }): string {
  const chunks: string[] = [];
  let copied = 0;
  for (const range of fencedCodeRanges({ content, opener: /```(?:json)?/g })) {
    if (!/"questions"\s*:\s*\[/.test(range.body)) continue;
    chunks.push(content.slice(copied, range.start), '[form schema was echoed here on a prior turn; stripped to avoid a loop.]');
    copied = range.end;
  }
  return chunks.join('') + content.slice(copied);
}
