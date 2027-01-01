/**
 * @module core/redaction-turns
 *
 * {@link redactSecrets} for a text too long to mask in one go, such as a large log file. The text is
 * read in windows, each with a margin of context on both sides; a window keeps the spans that start
 * in its own part, and the event loop gets a turn between windows. The caller supplies the turn (core
 * holds no timer), such as `setImmediate` wrapped in a promise. The output is that of
 * `redactSecrets`, with one limit: a quoted value that runs over line breaks past the margin is
 * masked to the end of the last line read, not to its far closing quote.
 */
import type { JsonValue } from './primitives/json.js';
import { parsedForRedaction, redactJsonValue, redactSecrets } from './redact.js';
import { collectSpans } from './redaction-collectors.js';
import { JSON_ESCAPED_RE } from './redaction-escaped.js';
import { collectStrictCardSpans, isIdField } from './redaction-cards.js';
import { maskedSpanText, mergeSpans, type Span } from './redaction-spans.js';
import { cardPolicy, type SecretRedactionOptions } from './redaction-patterns.js';

export interface TurnedRedactionOptions extends Pick<SecretRedactionOptions, 'extraPatterns' | 'redactPii' | 'redactCards' | 'cardMatching' | 'exactSecrets'> {
  /** Resolves once the event loop has had a turn. */
  turn: () => Promise<void>;
  /** Leave a short exact secret alone inside a longer word, as `redactValue` does. */
  wholeTokensOnly?: boolean | undefined;
  /** Characters each window is responsible for. Default 128 Ki. */
  windowChars?: number | undefined;
  /** Context read before and after them; doubled while a value runs past it. Default 16 Ki. */
  marginChars?: number | undefined;
}

const WINDOW_CHARS = 128 * 1024;
// How long `redactValueInTurns` masks before it gives the event loop a turn.
const TURN_BUDGET_MS = 20;
// A span ending this close to where a window was cut off may have been cut short by it.
const CUT_SLACK = 256;

interface Range {
  start: number;
  end: number;
}

interface Reading {
  text: string;
  margin: number;
  escaped: boolean;
  rules: Omit<TurnedRedactionOptions, 'turn' | 'windowChars' | 'marginChars'>;
}

export async function redactSecretsInTurns(
  { input }: { input: string },
  { turn, windowChars = WINDOW_CHARS, marginChars = 16 * 1024, ...settings }: TurnedRedactionOptions,
): Promise<string> {
  const rules = cardPolicy(settings);
  const windows = windowRanges({ text: input, size: Math.max(1, windowChars) });
  const margin = Math.max(1, marginChars);
  // Read card spans in the original text so a window cannot cut off a JSON key or token boundary.
  const cards = rules.redactCards === true ? collectStrictCardSpans(input) : [];
  const reading = { text: input, margin, rules: rules.redactCards === true ? { ...rules, redactCards: false } : rules,
    escaped: await hasEscapedText({ text: input, windows, margin, turn }) };
  let nextCard = 0;
  const output = maskedOutput(input);
  let open: Span[] = [];
  for (const part of windows) {
    if (part.start > 0) await turn();
    for (const span of ownSpans(reading, part)) open.push(span);
    while (nextCard < cards.length && cards[nextCard]!.start < part.end) {
      open.push(cards[nextCard]!);
      nextCard += 1;
    }
    open = output.settle(open, part.end);
  }
  output.settle(open, Number.POSITIVE_INFINITY);
  return output.finish();
}

/**
 * `redactValue` for a large result, such as thousands of records: the event loop gets a turn about
 * every 20 ms, and a long text is masked in windows. The output is that of `redactValue`.
 */
export async function redactValueInTurns(
  { value }: { value: unknown }, { turn, ...settings }: SecretRedactionOptions & Pick<TurnedRedactionOptions, 'turn'>,
): Promise<JsonValue> {
  try {
    const options = cardPolicy(settings);
    const parsed = parsedForRedaction(value);
    const structured = { ...options, wholeTokensOnly: true };
    const texts = { ordinary: new Set<string>(), ids: options.redactCards === true ? new Set<string>() : undefined };
    collectTexts(parsed, texts);
    const masked = await maskedTexts(texts.ordinary, structured, turn);
    const maskedIds = await maskedTexts(texts.ids ?? [], { ...structured, redactCards: false }, turn);
    return redactJsonValue(parsed, { ...structured, masked, maskedIds }, false);
  } catch {
    // As `redactValue`: never return the raw value or the error.
    return '[Unserializable]';
  }
}

/** Every distinct string and field name in parsed data. Identifier values are kept apart for their own pass. */
function collectTexts(value: JsonValue, texts: { ordinary: Set<string>; ids: Set<string> | undefined }, key = ''): void {
  if (typeof value === 'string') {
    (isIdField(key) ? texts.ids ?? texts.ordinary : texts.ordinary).add(value);
  } else if (Array.isArray(value)) {
    for (const entry of value) collectTexts(entry, texts, key);
  } else if (value !== null && typeof value === 'object') {
    for (const [field, entry] of Object.entries(value)) {
      texts.ordinary.add(field);
      collectTexts(entry, texts, field);
    }
  }
}

async function maskedTexts(
  texts: Iterable<string>, options: SecretRedactionOptions, turn: TurnedRedactionOptions['turn'],
): Promise<Map<string, string>> {
  const masked = new Map<string, string>();
  // The other policies write their own markers or add rules the windowed pass does not take.
  const windowed = options.policy === undefined || options.policy === 'conservative';
  let since = Date.now();
  for (const input of texts) {
    if (Date.now() - since >= TURN_BUDGET_MS) {
      await turn();
      since = Date.now();
    }
    masked.set(input, windowed && input.length > WINDOW_CHARS
      ? await redactSecretsInTurns({ input }, { ...options, turn })
      : redactSecrets({ input }, options));
  }
  return masked;
}

/** The parts of `text` in order, each cut after a line break where its second half holds one. */
function windowRanges({ text, size }: { text: string; size: number }): Range[] {
  const windows: Range[] = [];
  for (let start = 0; start < text.length;) {
    const limit = Math.min(text.length, start + size);
    // Searched in a slice: searching the whole text backwards costs its length again for every window.
    const half = start + Math.ceil(size / 2);
    const line = limit === text.length ? -1 : text.slice(half, limit).lastIndexOf('\n');
    const end = line < 0 ? limit : half + line + 1;
    windows.push({ start, end });
    start = end;
  }
  return windows;
}

/** Whether any part of the text holds escaped JSON, which makes every part worth reading unescaped. */
async function hasEscapedText({ text, windows, margin, turn }: {
  text: string; windows: readonly Range[]; margin: number; turn: TurnedRedactionOptions['turn'];
}): Promise<boolean> {
  for (const { start, end } of windows) {
    if (start > 0) await turn();
    if (JSON_ESCAPED_RE.test(text.slice(start, end + margin))) return true;
  }
  return false;
}

/** The spans that start in `part`, read again with a wider margin while one of them may be cut short. */
function ownSpans({ text, margin, escaped, rules }: Reading, part: Range): Span[] {
  for (let extra = margin; ; extra *= 2) {
    const from = Math.max(0, part.start - extra);
    const to = Math.min(text.length, part.end + extra);
    const own = collectSpans({ text: text.slice(from, to) }, { ...rules, extraPatterns: rules.extraPatterns ?? [], escaped } as SecretRedactionOptions)
      .map((span) => ({ ...span, start: span.start + from, end: span.end + from }))
      .filter((span) => span.start >= part.start && span.start < part.end);
    if (to === text.length || own.every((span) => span.end < to - CUT_SLACK)) return own;
  }
}

/** Writes the masked text as spans become final. */
function maskedOutput(text: string) {
  const parts: string[] = [];
  let cursor = 0;
  return {
    /** Masks every merged span ending before `boundary` and returns the spans a later window may still extend. */
    settle(spans: Span[], boundary: number): Span[] {
      for (const merged of mergeSpans(spans)) {
        if (merged.end >= boundary) return spans.filter((span) => span.start >= merged.start);
        parts.push(text.slice(cursor, merged.start), maskedSpanText(merged));
        cursor = merged.end;
      }
      return [];
    },
    finish: (): string => parts.join('') + text.slice(cursor),
  };
}
