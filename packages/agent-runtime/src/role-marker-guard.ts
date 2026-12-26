/** The host parses lowercase Markdown role headings as turn boundaries. Names such as
 * `User:` are ordinary labels, and title-case headings and inline mentions are ordinary prose.
 * Require a following character so a chunk ending on a role word can still grow into a word
 * such as `userland`. Use horizontal whitespace so a marker cannot span multiple lines. */
export const FABRICATED_ROLE_MARKER_RE =
  /(?:^|\n)[ \t]*##[ \t]+(?:user|assistant|assist|system)(?=[^a-z])/;

const ROLES: readonly string[] = ['user', 'assistant', 'assist', 'system'];
const MARKER_SYNTAX: Readonly<Record<string, RegExp>> = {
  indent: /^[ \t]$/,
  hash: /^#$/,
  separator: /^[ \t]$/,
};
const MARKER_NEXT: Readonly<Record<string, string>> = {
  indent: 'indent',
  hash: 'separator',
  separator: 'space',
};

export type RoleMarkerWarningEvent = { type: 'fabricated_role_marker'; marker: string; messageId: string };

export interface RoleMarkerGuard {
  /** Withholds any suffix that could become a marker, including its leading newline. */
  feedText(requiredArgs: { text: string }): string;
  /** Releases the unconfirmed suffix when this message ends. */
  flush(): string;
  /** Whether a fabricated marker was detected (further text is dropped). */
  readonly contaminated: boolean;
  /** If contaminated, the warning event to emit. `null` if clean. */
  warningEvent(): RoleMarkerWarningEvent | null;
}

/** Tracks the grammar only at line boundaries. The prefix can hold arbitrary indentation, so
 * keeping its original chunks separately avoids rescanning the growing prefix on every feed. */
function advanceMarker(prefix: string, char: string): string {
  const syntax = MARKER_SYNTAX[prefix];
  if (syntax?.test(char)) return MARKER_NEXT[prefix]!;
  if (prefix === 'indent' && char === '#') return 'hash';
  if (prefix === 'space' && /[ \t]/.test(char)) return 'space';
  const word = prefix === 'space' ? char : prefix + char;
  return ROLES.some(role => role.startsWith(word)) ? word : 'body';
}

function consumeText({ text, prefix }: { text: string; prefix: string }) {
  // A negative start means the candidate began in an earlier chunk (or at stream start).
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    const at = prefix === 'body' ? text.indexOf('\n', i) : i;
    if (at === -1) break;
    i = at;
    const char = text[i]!;
    if (ROLES.includes(prefix) && !/[a-z]/.test(char)) return { prefix, start, end: i, confirmed: true };
    if (char === '\n') {
      start = i;
      prefix = 'indent';
      continue;
    }
    prefix = advanceMarker(prefix, char);
  }
  return { prefix, start, end: text.length, confirmed: false };
}

export function createRoleMarkerGuard({ messageId }: { messageId: string }, _optional: Record<string, never> = {}): RoleMarkerGuard {
  let prefix = 'indent';
  let pending: string[] = [];
  // Every confirmed match includes `##` and a role, so its trimmed marker is nonempty.
  // A non-null marker is the contamination state as well as the warning payload.
  let marker: string | null = null;

  function flush(): string {
    const safe = pending.join('');
    pending = [];
    return safe;
  }

  return {
    get contaminated() { return marker !== null; },
    feedText({ text }) {
      if (marker !== null || text === '') return '';
      const result = consumeText({ text, prefix });
      prefix = result.prefix;

      // A candidate surviving from the previous feed still owns all held bytes.
      const sameCandidate = result.start < 0 && prefix !== 'body';
      const safe = sameCandidate ? '' : flush();
      if (result.confirmed) {
        const start = Math.max(0, result.start);
        marker = (flush() + text.slice(start, result.end)).trim();
        return safe + text.slice(0, start);
      }
      if (prefix === 'body') return safe + text;
      const start = Math.max(0, result.start);
      pending.push(text.slice(start));
      return safe + text.slice(0, start);
    },
    flush,
    warningEvent() {
      return marker === null ? null : { type: 'fabricated_role_marker', marker, messageId };
    },
  };
}

type GuardedTextState = { guard: RoleMarkerGuard; fullText: string };
type GuardedTextEventSink = (event: { type: 'text_delta'; delta: string } | RoleMarkerWarningEvent) => void;

function emitText({ state, delta, onEvent }: { state: GuardedTextState; delta: string; onEvent: GuardedTextEventSink }) {
  if (delta === '') return;
  state.fullText += delta;
  onEvent({ type: 'text_delta', delta });
}

/** Finishes a message before its terminal or tool events. */
export function flushGuardedText({ state, onEvent }: { state: GuardedTextState; onEvent: GuardedTextEventSink }) {
  emitText({ state, delta: state.guard.flush(), onEvent });
}

/** Emits the safe portion of a text delta and stops the caller after a role marker. */
export function emitGuardedTextDelta(
  { state, text, onEvent }: { state: GuardedTextState; text: string; onEvent: GuardedTextEventSink },
  _optional: Record<string, never> = {},
): 'continue' | 'break' {
  const safe = state.guard.feedText({ text });
  emitText({ state, delta: safe, onEvent });
  if (!state.guard.contaminated) return 'continue';
  const warn = state.guard.warningEvent();
  if (warn) onEvent(warn);
  return 'break';
}
