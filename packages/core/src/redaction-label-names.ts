/**
 * @module core/redaction-label-names
 *
 * Which names count as a secret label: the label itself, or a longer name that ends in it after
 * `_`, `-` or a camel-case step (`db_password`, `--api-key`, `dbPassword`). A label in the middle
 * of a name (`PASSWORD_MIN_LENGTH`) or glued inside a word (`monkey`) never counts, except known
 * compound names and deployment qualifiers, which are part of the vocabulary.
 * Arbitrary substrings such as `key` in `monkey` and policy fields such as `PASSWORD_MIN_LENGTH` stay readable.
 */
import { COMPOUND_SECRET_LABEL_RE, SECRET_FIELD_ENDING_RE } from './redaction-patterns.js';

export type SecretNamePosition = 'whole' | 'ending';

/** True when the character at `index` begins a new part of the name around it. */
function startsNamePart(text: string, index: number): boolean {
  const before = text.charAt(index - 1);
  if (before === '_' || before === '-') return true;
  const first = text.charAt(index);
  if (!/[A-Z]/.test(first)) return false;
  // `dbPassword`, and the end of an initialism as in `DBPassword`.
  return /[a-z0-9]/.test(before) || (/[A-Z]/.test(before) && /[a-z]/.test(text.charAt(index + 1)));
}

/** Recognize known glued names, with the same value rules as their separated spelling. */
export function compoundEnding(label: string): string | undefined {
  return COMPOUND_SECRET_LABEL_RE.test(label) ? /(?:password|passwd|pwd|token)$/i.exec(label)?.[0] : undefined;
}

/** Where a label found at `index` sits in its name; undefined when it is not a label. `open` and
 * `close` are the quotes around it: a whole label must have the same on both sides. O(1). */
export function secretNamePosition({ text, index, label = '', open = '', close = '' }: {
  text: string; index: number; label?: string | undefined; open?: string | undefined; close?: string | undefined;
}): SecretNamePosition | undefined {
  if (!/[\w-]/.test(text.charAt(index - 1))) {
    if (open !== close) return undefined;
    return compoundEnding(label) ? 'ending' : 'whole';
  }
  return open === '' && startsNamePart(text, index) ? 'ending' : undefined;
}

/** The longest secret label that `key` consists of or ends in. @complexity O(key length): each
 * position tries a fixed set of short words. */
export function secretFieldLabel({ key }: { key: string }): { label: string; position: SecretNamePosition } | undefined {
  const ending = new RegExp(SECRET_FIELD_ENDING_RE.source, SECRET_FIELD_ENDING_RE.flags);
  for (let match = ending.exec(key); match; match = ending.exec(key)) {
    const label = match[0];
    // A bare `key` is judged by the shape of its value, never as a whole label here.
    if (label.toLowerCase() === 'key' && match.index === 0) return undefined;
    const terminal = compoundEnding(label);
    if (match.index === 0 && !terminal) return { label, position: 'whole' };
    if (match.index === 0 || startsNamePart(key, match.index)) return { label: terminal ?? label, position: 'ending' };
    ending.lastIndex = match.index + 1;
  }
  return undefined;
}

// Whitespace is a value separator only after a complete long option. A bare label in prose and
// an option followed by another option or an assignment separator have no value to mask here.
const LONG_OPTION_VALUE_RE = /(?<!\S)--([a-z][\w-]*)[ \t]+(?=[^ \t\r\n=:])(?!--)/gi;

export function* secretFlagValues(text: string): Generator<{ index: number; start: number; label: string }> {
  if (!text.includes('--')) return;
  for (const match of text.matchAll(LONG_OPTION_VALUE_RE)) {
    const key = match[1]!;
    const label = secretFieldLabel({ key })?.label.toLowerCase();
    if (!label || (label === 'token' && isPlainTokenName({ text: key, labelEnd: key.length }))) continue;
    yield { index: match.index, start: match.index + match[0].length, label };
  }
}

// What a longer name ending in a label often holds instead of a secret.
const SWITCH_VALUE_RE = /^(?:true|false|null|undefined|none|yes|no|on|off|\d{1,3})[)\].,;}]*$/i;
// After `token`: a field name such as a form's `authenticity_token`, which joins words with `_`.
// A number or a single word is read as a secret; short counts are covered above.
const WORD_CHARS_RE = /^[a-z_]+[)\].,;}]*$/;
const JOINED_WORDS_RE = /[a-z]_[a-z]/;
// After `pwd`: a working directory.
const PATH_VALUE_RE = /^~?\//;
// Paging cursors and tokenizer markers are named `..._token` and are not credentials.
const PLAIN_TOKEN_NAME_RE = /(?:next|prev|previous|page|continuation|sync|resume|stop|pad|eos|bos|unk|sep|cls|max|min)[-_]?token$/i;

// Unquoted source code after a longer name, as in pasted files and stack traces: an arrow function,
// an opening bracket of nested data, a type name, or a reference that itself ends in a label. Each
// must end where code would, so a secret that only starts this way stays masked. All flat and bounded.
const CODE_VALUE_RE = new RegExp(
  '(?:\\(\\)(?=[\\s)\\]}>,;.:=]|$)|\\([\\w$, ]{0,64}\\) ?=>|[{\\[](?=[\\s"\'{\\]}]|$)'
    + '|(?:string|number|boolean|unknown|never|void|object)(?=[\\s)\\]}>,;|\\[]|$)'
    + '|[A-Za-z_$][A-Za-z_$?]{0,63}\\.[A-Za-z_$?.]{0,127}?(?:token|password|secret|cookie|api_?key)(?=[\\s)\\]}>,;]|$))',
  'iy',
);
// A call, generic or index, up to its opening bracket; it is code only when that bracket closes.
const OPEN_BRACKET_RE = /[A-Za-z_$][A-Za-z_$.?]{0,127}[(<[]/y;
const MAX_BRACKET_SPAN = 160;

/** True when the bracket at `at` has its partner on the same line. @complexity O(MAX_BRACKET_SPAN). */
function closesNearby(text: string, at: number): boolean {
  const open = text.charAt(at);
  const close = ')>]'.charAt('(<['.indexOf(open));
  const limit = Math.min(text.length, at + MAX_BRACKET_SPAN);
  let depth = 0;
  for (let index = at; index < limit; index++) {
    const char = text.charAt(index);
    if (char === '\n' || char === '\r') return false;
    if (char === open) depth++;
    else if (char === close && --depth === 0) return true;
  }
  return false;
}

/** True when the unquoted text at `start` reads as source code rather than a value. */
export function isCodeValue({ text, start }: { text: string; start: number }): boolean {
  // `NAME=value` with no gap assigns a value; only spaced text reads as code.
  if (!/\s/.test(text.charAt(start - 1))) return false;
  const code = new RegExp(CODE_VALUE_RE.source, CODE_VALUE_RE.flags);
  code.lastIndex = start;
  if (code.test(text)) return true;
  const call = new RegExp(OPEN_BRACKET_RE.source, OPEN_BRACKET_RE.flags);
  call.lastIndex = start;
  return call.test(text) && closesNearby(text, call.lastIndex - 1);
}

// A literal that is no credential, ending where its value does.
// The rest of a `==` or `===` comparison is no value either.
const LITERAL_RE = /(?:(?:true|false|null|undefined)(?=[)\].,;}]*(?:[\s"'&]|$))|={1,2}(?=\s))/y;
// `const token = getToken(x)`: a declaration whose value is a whole call of a name without digits.
const DECLARATION_RE = /\b(?:const|let|var)\s{1,4}[\w$]{0,64}$/;
const DECLARED_CALL_RE = /(?:await\s{1,4})?[A-Za-z_$]{1,64}(?:\.[A-Za-z_$]{1,64}){0,8}\([\w$ .,]{0,64}\)(?![^\s;,)\]}])/y;
// The word a sentence starts with after a prefix such as a tool's own name (`set_access_token: the ...`).
const SENTENCE_START_RE = /(?:the|an?|is|was|no|not|this|that|there|it|could|cannot|can|must|should|will|has|have|did|does|failed|expected|missing|unknown|invalid|required|nothing|please)(?= [A-Za-z'"<(])/iy;

function matchesAt(pattern: RegExp, text: string, start: number): boolean {
  const at = new RegExp(pattern.source, pattern.flags);
  at.lastIndex = start;
  return at.test(text);
}

/** True when the unquoted text at `start`, after the label at `labelStart`, is `true`, `false`,
 * `null`, `undefined`, or the call that a declared variable is set from. */
export function isLiteralOrDeclaredCall({ text, labelStart, start }: { text: string; labelStart: number; start: number }): boolean {
  if (matchesAt(LITERAL_RE, text, start)) return true;
  return DECLARATION_RE.test(text.slice(Math.max(0, labelStart - 80), labelStart)) && matchesAt(DECLARED_CALL_RE, text, start);
}

/** True when the unquoted text at `start` is the first word of a sentence. */
export function startsSentence({ text, start }: { text: string; start: number }): boolean {
  return /\s/.test(text.charAt(start - 1)) && matchesAt(SENTENCE_START_RE, text, start);
}

/** True when the name that ends at `labelEnd` is a paging or tokenizer `token`. */
export function isPlainTokenName({ text, labelEnd }: { text: string; labelEnd: number }): boolean {
  const from = Math.max(0, labelEnd - 24);
  const found = PLAIN_TOKEN_NAME_RE.exec(text.slice(from, labelEnd));
  if (!found) return false;
  const start = from + found.index;
  return !/[A-Za-z]/.test(text.charAt(start - 1)) || startsNamePart(text, start);
}

/** For a name that only ends in `label`: true when `value` is the kind such names hold in ordinary data. */
export function isOrdinaryValue({ label, value }: { label: string; value: string }): boolean {
  if (SWITCH_VALUE_RE.test(value)) return true;
  const word = label.toLowerCase();
  if (word === 'token') return WORD_CHARS_RE.test(value) && JOINED_WORDS_RE.test(value);
  return word === 'pwd' && PATH_VALUE_RE.test(value);
}
