/**
 * @module artifacts/text-suppression
 *
 * A streaming-text state machine that suppresses a tagged block (matched by
 * caller-supplied open/close patterns) from user-visible output while it's
 * still arriving — used to hide an artifact's raw markup from chat prose
 * while it streams in, without buffering the whole response first. Ported
 * from OD's `apps/daemon/src/artifacts/text-suppression.ts`.
 *
 * The core (`createTaggedTextSuppressor`) was already fully generic in the
 * origin — it takes its open/close regexes and open/close prefix-match
 * predicates as parameters, no product coupling. What needed de-branding
 * were the origin's two pre-built instances: `createDsmlArtifactTextSuppressor`
 * hardcoded OD's own "DSML" markup-language tag name family
 * (`<|DSML artifact>`/`<artifact>`) as its open/close patterns.
 * `createXmlTagTextSuppressor` below replaces it — a generic factory taking
 * the caller's own tag-name list instead of a hardcoded vocabulary. The
 * `tool_call`/`edit` pairing the origin's other instance
 * (`createToolCallTextSuppressor`) suppressed is a generic agent-protocol
 * convention, not OD-branded, and is kept as a named default instance.
 */

export type StreamTextEvent = { readonly type: 'text_delta'; readonly delta: string };
export type StreamEventSink = (event: StreamTextEvent) => void;

export interface ArtifactTextSuppressor {
  strip(required: { text: string }): string;
  flush(): string;
  isSuppressing(): boolean;
  hasPendingCandidate(): boolean;
  stats(): ArtifactTextSuppressorStats;
}

export interface ArtifactTextSuppressorStats {
  readonly suppressedChars: number;
  readonly suppressedChunks: number;
  readonly openedBlocks: number;
  readonly closedBlocks: number;
  readonly pendingCandidateChars: number;
  readonly suppressing: boolean;
}

const MAX_CANDIDATE_LENGTH = 512;

interface SuppressorState {
  suppressing: boolean;
  candidate: string;
  suppressedChars: number;
  suppressedChunks: number;
  openedBlocks: number;
  closedBlocks: number;
}

interface SuppressorMatchers {
  isSelfClosing?: (tag: string) => boolean;
  openRe: RegExp;
  closeRe: RegExp;
  isPossibleOpen: (required: { text: string }) => boolean;
  isPossibleClose: (required: { text: string }) => boolean;
}

function noteSuppressed(state: SuppressorState, text: string): void {
  if (text.length <= 0) return;
  state.suppressedChars += text.length;
  state.suppressedChunks += 1;
}

/** One step while inside a block: swallow up to the close tag, then hand the remainder back to `stripText`. */
function stripSuppressed(state: SuppressorState, matchers: SuppressorMatchers, current: string): string {
  const close = matchers.closeRe.exec(current);
  if (!close || close.index === undefined) {
    const closeCandidateStart = possibleTagStart(current, matchers.isPossibleClose);
    if (closeCandidateStart !== -1) {
      state.candidate = current.slice(closeCandidateStart);
      noteSuppressed(state, current.slice(0, closeCandidateStart));
    } else {
      noteSuppressed(state, current);
    }
    return '';
  }
  state.suppressing = false;
  const end = close.index + close[0].length;
  state.closedBlocks += 1;
  noteSuppressed(state, current.slice(0, end));
  return stripText(state, matchers, current.slice(end));
}

/** One step while visible: emit up to an open tag (then continue inside it) or hold back a possible tag start. */
function stripVisible(state: SuppressorState, matchers: SuppressorMatchers, current: string): string {
  const open = matchers.openRe.exec(current);
  if (open && open.index !== undefined) {
    const selfClosing = matchers.isSelfClosing?.(open[0]) === true;
    state.suppressing = !selfClosing;
    if (selfClosing) state.closedBlocks += 1;
    state.openedBlocks += 1;
    const prefix = current.slice(0, open.index);
    const tail = current.slice(open.index + open[0].length);
    noteSuppressed(state, open[0]);
    return `${prefix}${stripText(state, matchers, tail)}`;
  }

  const candidateStart = possibleTagStart(current, matchers.isPossibleOpen);
  if (candidateStart === -1) return current;

  state.candidate = current.slice(candidateStart);
  return current.slice(0, candidateStart);
}

function stripText(state: SuppressorState, matchers: SuppressorMatchers, text: string): string {
  const current = `${state.candidate}${text}`;
  state.candidate = '';
  return state.suppressing ? stripSuppressed(state, matchers, current) : stripVisible(state, matchers, current);
}

/**
 * Builds a suppressor for a tagged block delimited by `openRe`/`closeRe`.
 * `isPossibleOpen`/`isPossibleClose` decide whether a trailing `<...`
 * fragment (with no closing `>` yet) *could* still become a match once more
 * text arrives — this is what lets the suppressor hold back a
 * not-yet-decidable tail across streaming chunk boundaries instead of
 * either emitting a tag fragment early or hanging indefinitely on a `<` that
 * turns out to be unrelated text.
 */
export function createTaggedTextSuppressor(args: {
  openRe: RegExp;
  closeRe: RegExp;
  isPossibleOpen: (required: { text: string }) => boolean;
  isPossibleClose: (required: { text: string }) => boolean;
}, _optional: Record<string, never> = {}): ArtifactTextSuppressor {
  return buildSuppressor(args);
}

function buildSuppressor(args: SuppressorMatchers): ArtifactTextSuppressor {
  const state: SuppressorState = {
    suppressing: false,
    candidate: '',
    suppressedChars: 0,
    suppressedChunks: 0,
    openedBlocks: 0,
    closedBlocks: 0,
  };

  return {
    strip: ({ text }) => stripText(state, args, text),
    flush: () => {
      const text = state.candidate;
      state.candidate = '';
      return state.suppressing ? '' : text;
    },
    isSuppressing: () => state.suppressing,
    hasPendingCandidate: () => state.candidate.length > 0,
    stats: () => ({
      suppressedChars: state.suppressedChars,
      suppressedChunks: state.suppressedChunks,
      openedBlocks: state.openedBlocks,
      closedBlocks: state.closedBlocks,
      pendingCandidateChars: state.candidate.length,
      suppressing: state.suppressing,
    }),
  };
}

/** Feeds `text` through `suppressor` and emits a `text_delta` on `onEvent` only when something survives. Returns whether an event was emitted. */
export function emitWithTextSuppressor(
  { suppressor, onEvent, text }: { suppressor: ArtifactTextSuppressor; onEvent: StreamEventSink; text: string }, _optional: Record<string, never> = {},
): boolean {
  const delta = suppressor.strip({ text });
  if (!delta) return false;
  onEvent({ type: 'text_delta', delta });
  return true;
}

function possibleTagStart(text: string, predicate: (required: { text: string }) => boolean): number {
  const min = Math.max(0, text.length - MAX_CANDIDATE_LENGTH);
  let index = text.lastIndexOf('<');
  while (index >= min) {
    const tail = text.slice(index);
    if (predicate({ text: tail })) return index;
    if (index === 0) break;
    index = text.lastIndexOf('<', index - 1);
  }
  return -1;
}

// `text` is always a `possibleTagStart` tail slice starting at a `<`
// position (its only caller) — no `!text.startsWith('<')` re-check needed.
function compactTagCandidate(text: string, stripChars: RegExp): string | null {
  if (text.includes('>')) return null;
  return text.toLowerCase().replace(stripChars, '');
}

/**
 * Builds a suppressor for an XML-like `<tagName ...>...</tagName>` block (or
 * a bracket-pipe variant `<|tagName ...>...<|/tagName|>`), matched
 * case-insensitively against any of `tagNames`. Replaces the origin's
 * hardcoded "DSML" tag-name family with a caller-supplied vocabulary.
 */
export function createXmlTagTextSuppressor({ tagNames }: { tagNames: readonly string[] }, _optional: Record<string, never> = {}): ArtifactTextSuppressor {
  const canonicals = tagNames.filter((name) => name.length > 0).map((name) => name.toLowerCase());
  const namesPattern = canonicals.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') || '(?!)';
  const openRe = new RegExp(`(?:<\\s*\\|?\\s*(?:${namesPattern})(?=[\\s|/>])[^>]*>)`, 'i');
  const closeRe = new RegExp(`(?:<\\/(?:${namesPattern})>|<\\s*\\|?\\s*\\/\\s*(?:${namesPattern})\\s*\\|?\\s*>)`, 'i');

  function isPossibleOpen(text: string): boolean {
    if (text.includes('>') || canonicals.length === 0) return false;
    const tail = text.replace(/^<\s*\|?\s*/, '').toLowerCase();
    return canonicals.some((name) =>
      name.startsWith(tail) || (tail.startsWith(name) && /[\s|/]/.test(tail.charAt(name.length))),
    );
  }

  function isPossibleClose(text: string): boolean {
    const compact = compactTagCandidate(text, /[<|/\s]/g);
    if (compact === null || canonicals.length === 0) return false;
    return compact.length === 0 || canonicals.some((c) => c.startsWith(compact) || compact.startsWith(c));
  }

  return buildSuppressor({
    openRe,
    closeRe,
    isSelfClosing: (tag) => tag.endsWith('/>'),
    isPossibleOpen: ({ text }) => isPossibleOpen(text),
    isPossibleClose: ({ text }) => isPossibleClose(text),
  });
}

const TOOL_CALL_OPEN_RE = /(?:<\s*tool_call\b[^>]*>|<\s*edit\s*>)/i;
const TOOL_CALL_CLOSE_RE = /(?:<\/\s*tool_call\s*>|<\/\s*edit\s*>)/i;
const TOOL_CALL_CANONICALS = ['toolcall', 'edit'];

// Same reasoning as compactTagCandidate above: `text` always starts with
// `<` here (a `possibleTagStart` tail slice) — no re-check needed.
function isPossibleToolCallOpen(text: string): boolean {
  if (text.includes('>')) return false;
  const compact = text.toLowerCase().replace(/[<|,\s_-]/g, '');
  return compact.length === 0 || TOOL_CALL_CANONICALS.some((c) => c.startsWith(compact) || compact.startsWith(c));
}

function isPossibleToolCallClose(text: string): boolean {
  if (text.includes('>')) return false;
  const compact = text.toLowerCase().replace(/[<|/\s_-]/g, '');
  return compact.length === 0 || TOOL_CALL_CANONICALS.some((c) => c.startsWith(compact) || compact.startsWith(c));
}

/** Suppresses a `<tool_call>...</tool_call>` or `<edit>...</edit>` block — a generic agent-protocol convention, not product-branded. */
export function createToolCallTextSuppressor(_required: Record<string, never>, _optional: Record<string, never> = {}): ArtifactTextSuppressor {
  return createTaggedTextSuppressor({
    openRe: TOOL_CALL_OPEN_RE,
    closeRe: TOOL_CALL_CLOSE_RE,
    isPossibleOpen: ({ text }) => isPossibleToolCallOpen(text),
    isPossibleClose: ({ text }) => isPossibleToolCallClose(text),
  });
}
