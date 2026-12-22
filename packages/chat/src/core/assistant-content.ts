/**
 * @module assistant-content
 *
 * The ONE rule for turning a turn's events into its saved text `content`.
 *
 * Why it exists: `content` used to be every `text` event glued together (`out += ev.text`). A model
 * that writes a short note, calls a tool, then answers produced `"Need project id. Find
 * list_projects.`test_table` now exists…"` — the working note fused onto the answer mid-sentence,
 * in the saved row, the copy button, and any transcript rebuilt from it. The live pane already
 * shows those as separate steps (text, tool card, text); the saved string now keeps them apart too,
 * with a blank line (a Markdown paragraph break) wherever a tool call or card sat between them.
 *
 * One exception: a model may pause in the middle of a sentence to use a tool and then finish it.
 * That sentence stays whole (see `continuesSentence`), because a break there reads as two broken ones.
 *
 * Every producer of `content` must use this: the browser (`useConversation`) and any host that
 * saves a finished turn server-side. `interleaveMessageBlocks` accepts this shape and both older
 * ones, so rows saved before this change still render in order.
 */
import { dedupeToolUsesById } from './tool-events.js';
import { isSlowRunNotice } from './slow-run-notice.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

/** What separates two text runs that a tool call or card sat between. */
export const ASSISTANT_STEP_SEPARATOR = '\n\n';

function separatorBefore({ out, text }: { out: string; text: string }, _options = {}): string {
  if (out.length === 0 || out.endsWith(ASSISTANT_STEP_SEPARATOR) || text.startsWith('\n')) return '';
  return out.endsWith('\n') ? '\n' : ASSISTANT_STEP_SEPARATOR;
}

/** Only explicit step transitions separate text. Thinking-token heartbeats and raw diagnostics
 * may occur inside a streamed step and must never split its deltas; nor may a slow-run notice.
 * @complexity O(1); no mutation or I/O.
 */
export function isAssistantStepBoundary({ event }: { event: AgentEvent }, _options = {}): boolean {
  if (isSlowRunNotice({ event })) return false;
  if (event.kind === 'tool_use' || event.kind === 'ext' || event.kind === 'usage') return true;
  if (event.kind !== 'status') return false;
  if (event.code !== undefined) return event.code === 'step_start';
  return event.label === 'thinking' || event.label === 'running';
}

/** Sentence-ending punctuation, then any closing quotes, brackets or emphasis. */
const SENTENCE_END = /[.!?:…。！？]["'”’)\]*_`]*$/u;
/** A heading, code fence or table row is complete on its own line, whatever follows it. */
const STANDALONE_LINE = /^\s*(?:#{1,6}\s|```|~~~|\|)/;
/** Lower-case prose or closing punctuation; blank text decides nothing yet, so it adds no break. */
const SENTENCE_CONTINUATION = /^[ \t]*(?:$|\p{Ll}|[,;:?)\]]|!(?!\[)|\.(?:\s|$))/u;

/** Whether `after` finishes a sentence that `before` left open. Unclear cases keep the paragraph break.
 * @complexity O(length of the last line of `before`). */
function continuesSentence({ before, after }: { before: string; after: string }, _options = {}): boolean {
  const lastLine = before.slice(before.lastIndexOf('\n') + 1).trimEnd();
  if (lastLine === '' || SENTENCE_END.test(lastLine) || STANDALONE_LINE.test(lastLine)) return false;
  return SENTENCE_CONTINUATION.test(after);
}

/** Two halves of one sentence need a space only when neither side brought one. */
function sentenceJoint({ before, after }: { before: string; after: string }, _options = {}): string {
  return /\s$/.test(before) || !/^\p{Ll}/u.test(after) ? '' : ' ';
}

/** The text between two step boundaries, and where its events sit in the list it came from. */
interface AssistantTextRun {
  readonly text: string;
  readonly indexes: readonly number[];
  readonly separator: string;
  /** This run finishes the sentence the run before it left open. */
  readonly continues: boolean;
}

/** Whole runs, not single deltas, decide the separators: saved rows join their deltas, and both must
 * give the same text. A card between runs always separates them, since the later text may answer it.
 * @complexity O(n + total text length). */
function assistantTextRuns({ events }: { events: readonly AgentEvent[] }, { joinSentences = true } = {}): AssistantTextRun[] {
  const groups: { text: string; indexes: number[]; afterCard: boolean }[] = [];
  let boundary = true;
  let card = false;
  events.forEach((event, index) => {
    // The older saved shape also broke at slow-run notices.
    if (isAssistantStepBoundary({ event }) || (!joinSentences && isSlowRunNotice({ event }))) {
      boundary = true;
      card ||= event.kind === 'ext';
      return;
    }
    if (event.kind !== 'text' || event.text.length === 0) return;
    const current = groups.at(-1);
    if (current && !boundary) {
      current.text += event.text;
      current.indexes.push(index);
    } else groups.push({ text: event.text, indexes: [index], afterCard: card });
    boundary = false;
    card = false;
  });
  let before = '';
  return groups.map(({ text, indexes, afterCard }) => {
    const continues = joinSentences && !afterCard && continuesSentence({ before, after: text });
    const separator = continues ? sentenceJoint({ before, after: text }) : separatorBefore({ out: before, text });
    before += separator + text;
    return { text, indexes, separator, continues };
  });
}

/**
 * A turn's text, with a paragraph break between runs separated by a tool call or card, except where
 * the later run finishes the earlier run's sentence.
 * A replay of an already-seen tool ID is not a new step, matching the saved-event projection.
 *
 * @param events - The turn's events, in arrival order.
 * @param joinSentences - `false` gives the shape saved before sentences were kept whole.
 * @complexity O(n + total text length) time and O(n) space for n events.
 */
export function assistantContentFromEvents(
  { events }: { events: readonly AgentEvent[] | undefined }, { joinSentences = true }: { joinSentences?: boolean } = {},
): string {
  return assistantTextRuns({ events: dedupeToolUsesById({ events }) }, { joinSentences })
    .map(run => run.separator + run.text).join('');
}

/**
 * The same events with each interrupted sentence completed before the step that interrupted it, so a
 * renderer that places a tool card between text runs never cuts a sentence in two. Only the rest of
 * that paragraph moves; the following paragraphs stay after the card.
 *
 * @complexity O(n + total text length) time and O(n) space. The input is not mutated.
 */
export function completeSentencesBeforeSteps({ events }: { events: readonly AgentEvent[] }, _options = {}): readonly AgentEvent[] {
  const source = dedupeToolUsesById({ events });
  const runs = assistantTextRuns({ events: source });
  if (!runs.some(run => run.continues)) return events;
  const moved: AgentEvent[] = [...source];
  let target = 0;
  for (const { text, indexes, separator, continues } of runs) {
    if (!continues) { target = indexes.at(-1)!; continue; }
    const newline = text.indexOf('\n');
    const whole = newline === -1 || text.slice(newline).trim() === '';
    const head = whole ? text : text.slice(0, newline);
    editText({ events: moved, index: target }, current => current + separator + head);
    let remaining = head.length;
    for (const index of indexes) {
      editText({ events: moved, index }, current => {
        const kept = current.slice(remaining);
        remaining = Math.max(0, remaining - current.length);
        return kept;
      });
    }
    if (!whole) target = indexes.at(-1)!;
  }
  return moved;
}

function editText({ events, index }: { events: AgentEvent[]; index: number }, edit: (text: string) => string): void {
  const event = events[index];
  if (event?.kind === 'text') events[index] = { ...event, text: edit(event.text) };
}

/** The pre-2026-09-27 rule (plain concatenation), kept only so older saved rows still match. */
export function legacyAssistantContentFromEvents({ events }: { events: readonly AgentEvent[] | undefined }): string {
  let out = '';
  for (const ev of events ?? []) {
    if (ev.kind === 'text') out += ev.text;
  }
  return out;
}
