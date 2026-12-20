import { exactNeedles, EXACT_SECRET_MARKER, hasExactTokenCharacter } from './redaction-exact-secrets.js';
import { CATEGORY, type SecretRedactionOptions } from './redaction-patterns.js';
import { mergeSpans, type Span } from './redaction-spans.js';
import type { StreamingRedactor } from './redaction-stream.js';

interface Prefix {
  children: Map<string, Prefix>;
  ending?: 'anywhere' | 'token-boundary';
}

interface Candidate {
  start: number;
  prefix: Prefix;
}

function prefixNode(): Prefix {
  return { children: new Map() };
}

function buildPrefixes(secrets: NonNullable<SecretRedactionOptions['exactSecrets']>): {
  anywhere: Prefix;
  atBoundary: Prefix;
} {
  const anywhere = prefixNode();
  const atBoundary = prefixNode();
  for (const [needle, substring] of exactNeedles(secrets, true)) {
    const first = Array.from(needle.slice(0, 2))[0] ?? '';
    const last = Array.from(needle.slice(-2)).at(-1) ?? '';
    const root = !substring && hasExactTokenCharacter(first) ? atBoundary : anywhere;
    const leaf = insertNeedle(root, needle);
    leaf.ending = !substring && hasExactTokenCharacter(last) ? 'token-boundary' : 'anywhere';
  }
  return { anywhere, atBoundary };
}

function insertNeedle(root: Prefix, needle: string): Prefix {
  let prefix = root;
  for (let index = 0; index < needle.length; index++) {
    const unit = needle.charAt(index);
    const next = prefix.children.get(unit) ?? prefixNode();
    prefix.children.set(unit, next);
    prefix = next;
  }
  return prefix;
}

/** Keeps literal match positions through suppression without retaining the suppressed text. */
function createExactMatcher(secrets: NonNullable<SecretRedactionOptions['exactSecrets']>) {
  const { anywhere, atBoundary } = buildPrefixes(secrets);
  let active: Candidate[] = [];
  let boundaryMatches: Span[] = [];
  let leftContext = '';

  function resolveBoundary(right: string): Span[] {
    const completed = hasExactTokenCharacter(right) ? [] : boundaryMatches;
    boundaryMatches = [];
    return completed;
  }

  function advance({ offset, right }: { offset: number; right: string }) {
    const unit = right.charAt(0);
    const completed = resolveBoundary(right);
    const continuing: Candidate[] = [];
    active.push({ start: offset, prefix: anywhere });
    // A token-only needle cannot begin after a Unicode letter or number.
    if (!hasExactTokenCharacter(Array.from(leftContext).at(-1) ?? '')) {
      active.push({ start: offset, prefix: atBoundary });
    }
    leftContext = leftContext.slice(-1) + unit;
    for (const { start, prefix } of active) {
      const next = prefix.children.get(unit);
      if (!next) continue;
      if (next.children.size > 0) continuing.push({ start, prefix: next });
      recordEnding({ start, offset, ending: next.ending }, { completed, boundaryMatches });
    }
    active = continuing;
    const unresolved = Math.min(active[0]?.start ?? offset + 1, boundaryMatches[0]?.start ?? offset + 1);
    return { completed, unresolved };
  }

  return { advance, resolveBoundary };
}

function recordEnding({ start, offset, ending }: {
  start: number;
  offset: number;
  ending: Prefix['ending'];
}, { completed, boundaryMatches }: { completed: Span[]; boundaryMatches: Span[] }): void {
  if (ending === undefined) return;
  // An alphanumeric ending needs the next complete code point before it can be committed.
  const matches = ending === 'token-boundary' ? boundaryMatches : completed;
  matches.push({ start, end: offset + 1, category: CATEGORY.exactSecret });
}

function writeResolved({ text, start, end, spans, marker }: {
  text: string;
  start: number;
  end: number;
  spans: readonly Span[];
  marker: string;
}): string {
  let cursor = start;
  let output = '';
  for (const span of spans) {
    if (span.end > end) break;
    output += text.slice(cursor - start, span.start - start) + marker;
    cursor = span.end;
  }
  return output + text.slice(cursor - start, end - start);
}

export function createExactRedactionStream(options: SecretRedactionOptions, limit: number): StreamingRedactor {
  const marker = options.marker ?? EXACT_SECRET_MARKER;
  const matcher = createExactMatcher(options.exactSecrets ?? []);
  let held = '';
  let heldStart = 0;
  let offset = 0;
  let spans: Span[] = [];
  let suppressing = false;
  let highSurrogate = '';

  function release(unresolved: number): string {
    if (unresolved <= heldStart) return '';
    // Single spans are already in output order.
    if (spans.length > 1) spans = mergeSpans(spans, { keepAdjacent: true });
    // An unfinished candidate may overlap a completed match and extend its marker.
    const crossing = spans.find(span => span.start < unresolved && span.end > unresolved);
    const end = crossing?.start ?? unresolved;
    const output = writeResolved({ text: held, start: heldStart, end, spans, marker });
    held = held.slice(end - heldStart);
    heldStart = end;
    spans = spans.filter(span => span.end > end);
    return output;
  }

  function consume(right: string): string {
    const at = offset;
    offset += 1;
    const { completed, unresolved } = matcher.advance({ offset: at, right });
    if (suppressing) {
      // Wait until no unfinished match from the suppressed text can consume more input.
      if (unresolved < at) return '';
      // A match can finish on the boundary character itself.
      if (completed.some(span => span.start < at && span.end > at)) return '';
      suppressing = false;
    }
    if (held.length === 0) heldStart = at;
    held += right.charAt(0);
    spans = spans.concat(completed.filter(span => span.start >= heldStart));
    const output = release(unresolved);
    // Apply the bound only to text that still intersects an unresolved match.
    if (held.length < limit) return output;
    held = '';
    spans = [];
    suppressing = true;
    return output + marker;
  }

  function consumePoint(point: string): string {
    let output = '';
    for (let index = 0; index < point.length; index++) output += consume(point.slice(index));
    return output;
  }

  return {
    push(delta) {
      const text = highSurrogate + delta;
      // Wait for the low surrogate so a split Unicode token boundary is decided correctly.
      highSurrogate = /[\uD800-\uDBFF]/.test(text.slice(-1)) ? text.slice(-1) : '';
      const complete = text.slice(0, text.length - highSurrogate.length);
      let output = '';
      for (const point of complete) output += consumePoint(point);
      return output;
    },
    flush() {
      // EOF ends suppression without releasing any withheld continuation.
      if (suppressing) return '';
      const output = consumePoint(highSurrogate);
      highSurrogate = '';
      // Suppression may still be active after processing the final code unit.
      if (suppressing) return output;
      spans = spans.concat(matcher.resolveBoundary(''));
      return output + release(offset);
    },
  };
}
