import { redactSecrets } from './redact.js';
import { exactNeedles } from './redaction-exact-secrets.js';
import type { SecretRedactionOptions } from './redaction-patterns.js';
import type { StreamingRedactor } from './redaction-stream.js';
import { createPrivateKeyLineRedactor } from './secret-shapes.js';

const CUT_MARKER = '[cut]';
const KEY_DELIMITER = /-----(?:BEGIN|END) [A-Z ]{0,40}?PRIVATE KEY-----/g;
// Longer than any delimiter KEY_DELIMITER can match, so one split across two chunks is still seen.
const DELIMITER_TAIL = 80;

interface LineRules {
  /** The line with private key bodies removed; empty when the whole line belongs to a key. */
  withoutKeys(text: string): string;
  redact(text: string): string;
  /** Keep the key-block state right for text that is being thrown away. Delimiters that end
   * within the first `seen` characters were already counted. */
  observe(text: string, seen: number): void;
  needles: readonly string[];
}

/** A multi-line secret can only match one line at a time, so each of its lines is a secret too. */
function lineSecrets(secrets: SecretRedactionOptions['exactSecrets']): string[] {
  return (secrets ?? []).flatMap((secret) => {
    if (!secret) return [];
    const parts = secret.split(/\r?\n/).filter((part) => part !== secret && /[\p{L}\p{N}]/u.test(part));
    return [secret, ...parts];
  });
}

function lineRules(options: SecretRedactionOptions): LineRules {
  const exactSecrets = lineSecrets(options.exactSecrets);
  const rules = { ...options, exactSecrets };
  // Exact-only replaces supplied secrets and nothing else, key blocks included.
  const keys = options.policy === 'exact-only' ? undefined : createPrivateKeyLineRedactor({});
  return {
    withoutKeys: (text) => keys ? keys.redact({ text }) : text,
    redact: (text) => redactSecrets({ input: text }, rules),
    observe(text, seen) {
      for (const match of text.matchAll(KEY_DELIMITER)) {
        if (match.index! + match[0].length > seen) keys?.redact({ text: match[0] });
      }
    },
    needles: [...exactNeedles(exactSecrets).keys()],
  };
}

/** Drop what the cut may have split: the last word, any digit groups before it (cards and phone
 * numbers contain spaces), then the start of a supplied secret that contains spaces. */
function trimCut(text: string, needles: readonly string[]): string {
  let end = text.length;
  while (end > 0 && !/\s/.test(text[end - 1]!)) end -= 1;
  while (end > 0 && /[\d\s().+-]/.test(text[end - 1]!)) end -= 1;
  const kept = text.slice(0, end);
  return kept.slice(0, kept.length - needles.reduce((longest, needle) => Math.max(longest, startedLength(kept, needle)), 0));
}

/** How many characters at the end of `text` are the beginning of `needle`. */
function startedLength(text: string, needle: string): number {
  let length = Math.min(text.length, needle.length - 1);
  while (length > 0 && !text.endsWith(needle.slice(0, length))) length -= 1;
  return length;
}

/** The redacted start of a line that ran past the limit, and the terminator it will need. */
function cutLine(rules: LineRules, start: string): { output: string; terminator: string } {
  const visible = rules.withoutKeys(start);
  if (visible === '') return { output: '', terminator: '' };
  const body = rules.redact(trimCut(visible, rules.needles)).trimEnd();
  return { output: body ? `${body} ${CUT_MARKER}` : CUT_MARKER, terminator: '\n' };
}

function finishedLine(rules: LineRules, raw: string): string {
  const carriage = raw.endsWith('\r');
  const line = carriage ? raw.slice(0, -1) : raw;
  const visible = rules.withoutKeys(line);
  // A line swallowed by a key block takes its terminator with it.
  if (visible === '' && line !== '') return '';
  return rules.redact(visible) + (carriage ? '\r\n' : '\n');
}

/** Redacts and releases one finished line at a time; `limit` bounds each line. */
export function createLineRedactionStream(options: SecretRedactionOptions, limit: number): StreamingRedactor {
  const rules = lineRules(options);
  let held = '';
  // Set while the rest of an over-long line is being discarded.
  let discarding: { tail: string; terminator: string } | undefined;

  function discard(text: string, state: { tail: string }): void {
    const window = state.tail + text;
    rules.observe(window, state.tail.length);
    state.tail = window.slice(-DELIMITER_TAIL);
  }

  function take(part: string): string {
    if (discarding) {
      discard(part, discarding);
      return '';
    }
    if (part.length <= limit - held.length) {
      held += part;
      return '';
    }
    const room = limit - held.length;
    const start = held + part.slice(0, room);
    held = '';
    const { output, terminator } = cutLine(rules, start);
    discarding = { tail: start.slice(-DELIMITER_TAIL), terminator };
    discard(part.slice(room), discarding);
    return output;
  }

  function endLine(): string {
    if (discarding) {
      const { terminator } = discarding;
      discarding = undefined;
      return terminator;
    }
    const raw = held;
    held = '';
    return finishedLine(rules, raw);
  }

  return {
    push(delta) {
      const [first = '', ...rest] = delta.split('\n');
      return rest.reduce((output, part) => output + endLine() + take(part), take(first));
    },
    flush() {
      const line = held;
      held = '';
      return line === '' ? '' : rules.redact(rules.withoutKeys(line));
    },
  };
}
