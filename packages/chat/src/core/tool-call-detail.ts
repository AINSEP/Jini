/**
 * The expanded body of a tool-call row: what the agent sent, what came back, and — when nothing
 * came back — why. Shared by every card in `react/components/ToolCard.tsx` so no row kind (a CLI
 * built-in like WebFetch, an unknown MCP tool, a card tool such as `assistant_ask_choice` still
 * waiting on the person's answer) is left without a readable call.
 */
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { formatToolOutputForDisplay } from './tool-output.js';
import { readablePayload } from './tool-readable.js';
import { redactUserText, type RedactUserText } from './user-text-redaction.js';

/** The note keys a row shows instead of (or beside) a result. English text doubles as the i18n key, as everywhere else in this package. */
export type ToolCallDetailNote =
  | 'Waiting for the result or answer…'
  | 'No result was recorded for this call.'
  | 'The run ended before this call returned a result.'
  | 'The tool did not confirm whether the call completed.'
  | 'Finished with no output.'
  | 'Failed without an error message.';

export interface ToolCallDetail {
  /** The call's input, pretty-printed and redacted; `null` when there is none or it cannot be serialized. */
  readonly inputText: string | null;
  /** The result's text, re-indented when JSON and redacted; `null` when there is no result text. */
  readonly outputText: string | null;
  /** Why there is no output, when there is none; `null` when the output says it all. */
  readonly noteKey: ToolCallDetailNote | null;
}

export interface ToolCallDetailOptions {
  readonly runStreaming?: boolean;
  readonly runSucceeded?: boolean;
  /** Per-block display cap; a longer input or output is cut with an ellipsis. Defaults to 10 000. */
  readonly maxChars?: number;
  /** Defaults to the chat text policy, so a tool call never shows a key the rest of the chat would hide. */
  readonly redact?: RedactUserText;
  /**
   * `"display"` (default) shows a refused-arguments or disconnected-page protocol error in plain words;
   * a refused call also keeps the first line of the original, which names the argument. `"copy-diagnostic"`
   * keeps that protocol text for a person who chose to copy it for support, still through the same
   * formatter, redactor, and cap. It must never be rendered: the protocol text is for the assistant
   * to repair its call, not a user-facing explanation.
   */
  readonly resultPresentation?: 'display' | 'copy-diagnostic';
}

const DEFAULT_MAX_CHARS = 10_000;
/** `projectEcho`'s stand-in for a result the bridge row already shows. */
const DELEGATED_ECHO = /^Result shown by delegated call \S+\.$/;

/**
 * Builds the readable detail for one tool call.
 *
 * @param required.input - The `tool_use` event's input, any shape.
 * @param required.result - The paired `tool_result`, when one arrived.
 * @param options - Run state that explains a missing result, the display cap, and the redactor.
 * @returns Display-ready input and output text plus a note when the output is absent.
 * @complexity O(n) in the serialized input plus result length.
 */
export function describeToolCallDetail(
  { input, result }: { readonly input: unknown; readonly result?: { readonly content: string; readonly isError?: boolean; readonly outcome?: 'unknown' } | undefined },
  { runStreaming = false, runSucceeded = false, maxChars = DEFAULT_MAX_CHARS, redact = redactUserText, resultPresentation = 'display' }: ToolCallDetailOptions = {},
): ToolCallDetail {
  const serialized = serializeInput(input);
  const shown = serialized === null || resultPresentation !== 'display' ? serialized : readablePayload({ json: serialized, redact }) ?? serialized;
  const inputText = showSafely({ text: shown, redact, maxChars });
  const { text, noteKey } = selectOutputOrNote({ result, runStreaming, runSucceeded, resultPresentation, redact });
  return { inputText, outputText: showSafely({ text, redact, maxChars }), noteKey };
}

/** Redacts, then caps — never the reverse, so a cut can never leave part of a secret the redactor would have matched whole. */
export function showSafely(
  { text, redact, maxChars }: { text: string | null; redact: RedactUserText; maxChars: number },
  _optional = {},
): string | null {
  return text === null ? null : truncateToolText({ text: redact({ text: text }).text, max: maxChars });
}

/** The unredacted output text to show, or the note explaining why there is none. */
function selectOutputOrNote(
  { result, runStreaming, runSucceeded, resultPresentation, redact }: { result: Parameters<typeof describeToolCallDetail>[0]['result']; runStreaming: boolean; runSucceeded: boolean; resultPresentation: 'display' | 'copy-diagnostic'; redact: RedactUserText },
  _optional = {},
): { text: string | null; noteKey: ToolCallDetailNote | null } {
  if (!result) return { text: null, noteKey: missingResultNote({ runStreaming, runSucceeded }) };
  // A transport interruption can carry diagnostics without establishing a tool outcome.
  if (result.outcome === 'unknown') return {
    text: result.content.trim() ? resultText({ result, resultPresentation, redact }) : null,
    noteKey: 'The tool did not confirm whether the call completed.',
  };
  if (!result.content.trim()) return { text: null, noteKey: result.isError ? 'Failed without an error message.' : 'Finished with no output.' };
  return { text: resultText({ result, resultPresentation, redact }), noteKey: null };
}

/**
 * The output text before redaction and the cap: the plain-words sentence for a model-facing protocol
 * error on the display path, the formatted tool output otherwise. Copy-diagnostic mode skips only that
 * substitution.
 * @complexity O(n) in the result length.
 */
function resultText(
  { result, resultPresentation, redact }: { result: { readonly content: string; readonly isError?: boolean }; resultPresentation: 'display' | 'copy-diagnostic'; redact: RedactUserText },
  _optional: Record<string, never> = {},
): string {
  const plainWords = resultPresentation === 'display' && result.isError === true ? plainWordsFor(result.content, redact) : undefined;
  if (plainWords !== undefined) return plainWords;
  if (resultPresentation === 'display') {
    // The CLI's shortened echo names an internal call id that means nothing to a person.
    if (DELEGATED_ECHO.test(result.content)) return 'This result is shown with the step that ran it.';
    const readable = readablePayload({ json: result.content, redact });
    if (readable !== undefined) return readable;
  }
  return formatToolOutputForDisplay({ text: result.content });
}

function plainWordsFor(content: string, redact: RedactUserText): string | undefined {
  if (isRefusedArgumentsError(content)) return `${REFUSED_ARGUMENTS_SENTENCE}\n${refusedArgumentsLine(content, redact)}`;
  if (FRONTEND_DISCONNECTED.test(content)) {
    const reference = /\(error ERR-[a-f0-9]{4}(?:-[a-f0-9]{4}){3}\)\s*$/i.exec(content)?.[0].trim();
    return reference ? `${FRONTEND_DISCONNECTED_SENTENCE} ${reference}` : FRONTEND_DISCONNECTED_SENTENCE;
  }
  return HTTP_REFUSAL.exec(content)?.[1]?.trim() || undefined;
}

/**
 * The tool server words a refused call for the model that made it ("invalid arguments for <tool>: change
 * `path`: ..." plus the accepted-argument contract) so it can repair the call. That text is protocol, not
 * something a person can act on, so the card leads with plain words and keeps only the line naming the
 * argument, without the contract; the model still receives the original.
 */
const REFUSED_ARGUMENTS_PREFIX = 'invalid arguments for ';
const REFUSED_ARGUMENTS_SENTENCE = 'This step did not run because the assistant sent details the tool could not use. It usually corrects itself and tries again.';

function isRefusedArgumentsError(content: string): boolean {
  return content.trimStart().startsWith(REFUSED_ARGUMENTS_PREFIX);
}

/** Redacts the whole text before cutting it to one line, so a secret spanning lines is matched whole. */
function refusedArgumentsLine(content: string, redact: RedactUserText): string {
  const [line = ''] = redact({ text: content.trimStart() }).text.split('\n');
  return cutArgumentContract(line);
}

/** Drops the contract tail. The marker is found on its own: a pattern that also absorbed the spaces
 *  before it would backtrack badly on a long run of spaces in a tool's error. */
function cutArgumentContract(line: string): string {
  const at = line.search(/Input schema\b|Accepted arguments:/);
  if (at < 0) return line;
  const kept = line.slice(0, at).trimEnd();
  return kept.endsWith(';') ? kept.slice(0, -1).trimEnd() : kept;
}

/**
 * The daemon words a lost page for the model ("frontend_disconnected (retryable): ..." plus host
 * instructions). The stored result is usually that message alone; the optional prefixes are the ones
 * a provider tool loop, a stringified `Error`, and the daemon's HTTP error formatter put in front.
 */
const FRONTEND_DISCONNECTED = /^\s*(?:\[tool error\] |Error: )?(?:HTTP \d{3}: TOOL_EXECUTION_FAILED: )?frontend_disconnected \(retryable\):/;
const FRONTEND_DISCONNECTED_SENTENCE = 'The page this step needed was not connected, so the step may not have finished. If this keeps happening, reload the page.';

const HTTP_REFUSAL = /^\s*(?:\[tool error\] |Error: )?HTTP 4\d{2}: (?:[A-Z][A-Z0-9_]*: )?([\s\S]+)$/;

/** Per-block cap for the text a collapsed row keeps mounted — see {@link describeCollapsedToolCall}. */
export const COLLAPSED_DETAIL_MAX_CHARS = 400;

/**
 * The short, single-node text a collapsed row keeps in the DOM in place of its full detail. A long
 * chat mounts hundreds of collapsed rows (713 in a 38-message chat, 3.45 MB of hidden text at the
 * full 10 000-char cap), so the full panel is mounted only while open; this keeps the gist —
 * input, then output or the note explaining its absence — readable through the row's
 * `textContent` for a `page.*` DOM reader that never clicks.
 *
 * @param required - Same as {@link describeToolCallDetail}.
 * @param options - Same as {@link describeToolCallDetail}; `maxChars` defaults to {@link COLLAPSED_DETAIL_MAX_CHARS}.
 * @returns Input (when it has a JSON form) and output or note, joined by a newline — never empty, since a missing output always carries a note.
 * @complexity O(n) in the serialized input plus result length (redaction runs before the cap).
 */
export function describeCollapsedToolCall(
  required: Parameters<typeof describeToolCallDetail>[0],
  options: ToolCallDetailOptions = {},
): string {
  const detail = describeToolCallDetail(required, { maxChars: COLLAPSED_DETAIL_MAX_CHARS, ...options });
  const output = collapsedOutput({ result: required.result, detail, options });
  return [detail.inputText, output, detail.noteKey].filter((part): part is string => part !== null).join('\n');
}

function collapsedOutput({ result, detail, options }: {
  result: Parameters<typeof describeToolCallDetail>[0]['result'];
  detail: ToolCallDetail;
  options: ToolCallDetailOptions;
}): string | null {
  const max = options.maxChars ?? COLLAPSED_DETAIL_MAX_CHARS;
  // Inspect only a truncated display result. Preserve diagnostic copy and compact results verbatim.
  if (options.resultPresentation === 'copy-diagnostic' || !result || detail.outputText?.length !== max) return detail.outputText;
  return orFallbackSync({
    work: () => summarizeStructuredOutput(result.content, max) ?? detail.outputText,
    fallback: detail.outputText,
    step: 'Summarize tool output',
  });
}

function summarizeStructuredOutput(content: string, max: number): string | null {
  const first = content.trimStart()[0];
  if (first !== '{' && first !== '[') return null;
  const value = JSON.parse(content) as Record<string, unknown> | unknown[];
  // Counts convey the shape without mounting fields or values from the tool result.
  const summary = Array.isArray(value) ? `List with ${value.length} items` : `Object with ${Object.keys(value).length} fields`;
  return truncateToolText({ text: summary, max });
}

function missingResultNote({ runStreaming, runSucceeded }: { runStreaming: boolean; runSucceeded: boolean }): ToolCallDetailNote {
  if (runStreaming) return 'Waiting for the result or answer…';
  return runSucceeded ? 'No result was recorded for this call.' : 'The run ended before this call returned a result.';
}

/** A string input is shown as given (re-indented only when it is itself a JSON object/array); anything else is pretty JSON, or `null` when it has no JSON form (circular, a function). */
function serializeInput(input: unknown): string | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'string') return formatToolOutputForDisplay({ text: input });
  return orFallbackSync({ work: () => JSON.stringify(input, null, 2) ?? null, fallback: null, step: 'Format tool input for display' });
}

export function truncateToolText({ text, max }: { text: string; max: number }): string {
  return text.length <= max ? text : text.slice(0, max - 1) + '…';
}
