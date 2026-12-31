/**
 * The attributes of a start tag's text, read in one forward pass. A tag is what an author typed, so
 * no input may make the read slow: a regular expression for the same shape backtracks.
 */

/**
 * One attribute of a start tag: its name, and its value in whichever quoting it was written. `start`
 * is where the whitespace before its name begins, and `end` is just past what was written.
 */
type Attribute = { start: number; nameStart: number; end: number; name: string; value: string };

const space = /\s/u;
const nameChar = /[^\s"'<>/=]/u;
const bareChar = /[^\s"'=<>`]/u;

/** The first position from `at` whose character is not of this kind. */
function past(text: string, at: number, kind: RegExp) {
  let end = at;
  while (end < text.length && kind.test(text[end]!)) end += 1;
  return end;
}

/** The value written from `at`, quoted or bare. Undefined when there is none, or its quote never closes. */
function readValue(text: string, at: number) {
  const quote = text[at];
  if (quote === '"' || quote === "'") {
    const close = text.indexOf(quote, at + 1);
    return close < 0 ? undefined : { value: text.slice(at + 1, close), end: close + 1 };
  }
  const end = past(text, at, bareChar);
  return end === at ? undefined : { value: text.slice(at, end), end };
}

/** The `= value` after a name. An attribute without one ends with its name. */
function readAssignment(text: string, nameEnd: number) {
  const equals = past(text, nameEnd, space);
  const written = text[equals] === '=' ? readValue(text, past(text, equals + 1, space)) : undefined;
  return written ?? { value: '', end: nameEnd };
}

/** The attribute whose leading whitespace begins at `start`, if a name follows it, and where to read on. */
function attributeAt(text: string, start: number): { attribute?: Attribute; next: number } {
  const nameStart = past(text, start, space);
  const nameEnd = past(text, nameStart, nameChar);
  if (nameEnd === nameStart) return { next: nameStart };
  const { value, end } = readAssignment(text, nameEnd);
  return { attribute: { start, nameStart, end, name: text.slice(nameStart, nameEnd), value }, next: end };
}

/** Every attribute that follows whitespace, in order. Anything else is skipped. */
export function startTagAttributes(text: string): Attribute[] {
  const found: Attribute[] = [];
  let at = 0;
  while (at < text.length) {
    if (space.test(text[at]!)) {
      const { attribute, next } = attributeAt(text, at);
      if (attribute) found.push(attribute);
      at = next;
    } else at += 1;
  }
  return found;
}
