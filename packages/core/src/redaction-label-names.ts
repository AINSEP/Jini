/**
 * @module core/redaction-label-names
 *
 * Which names count as a secret label: the label itself, or a longer name that ends in it after
 * `_`, `-` or a camel-case step (`db_password`, `--api-key`, `dbPassword`). A label in the middle
 * of a name (`PASSWORD_MIN_LENGTH`) or glued inside a word (`monkey`) never counts.
 */
import { SECRET_FIELD_ENDING_RE } from './redaction-patterns.js';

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

/** Where a label found at `index` sits in its name; undefined when it is not a label. `open` and
 * `close` are the quotes around it: a whole label must have the same on both sides. O(1). */
export function secretNamePosition({ text, index, open = '', close = '' }: {
  text: string; index: number; open?: string | undefined; close?: string | undefined;
}): SecretNamePosition | undefined {
  if (!/[\w-]/.test(text.charAt(index - 1))) return open === close ? 'whole' : undefined;
  return open === '' && startsNamePart(text, index) ? 'ending' : undefined;
}

/** The longest secret label that `key` consists of or ends in. @complexity O(key length): each
 * position tries a fixed set of short words. */
export function secretFieldLabel({ key }: { key: string }): { label: string; position: SecretNamePosition } | undefined {
  const ending = new RegExp(SECRET_FIELD_ENDING_RE.source, SECRET_FIELD_ENDING_RE.flags);
  for (let match = ending.exec(key); match; match = ending.exec(key)) {
    const label = match[0];
    // A bare `key` is judged by the shape of its value, never as a whole label here.
    if (match.index === 0) return label.toLowerCase() === 'key' ? undefined : { label, position: 'whole' };
    if (startsNamePart(key, match.index)) return { label, position: 'ending' };
    ending.lastIndex = match.index + 1;
  }
  return undefined;
}

// What a longer name ending in a label often holds instead of a secret.
const SWITCH_VALUE_RE = /^(?:true|false|null|undefined|none|yes|no|on|off|\d{1,3})[)\].,;}]*$/i;
// After `token`: a count, or a field name such as a form's `authenticity_token`.
const COUNT_OR_FIELD_NAME_RE = /^(?:\d+|[a-z_]+)[)\].,;}]*$/;
// After `pwd`: a working directory.
const PATH_VALUE_RE = /^~?\//;
// Paging cursors and tokenizer markers are named `..._token` and are not credentials.
const PLAIN_TOKEN_NAME_RE = /(?:next|prev|previous|page|continuation|sync|resume|stop|pad|eos|bos|unk|sep|cls|max|min)[-_]?token$/i;

// Unquoted source code after a longer name, as in pasted files and stack traces: an arrow function,
// an opening bracket of nested data, a type name, a call, generic or index, or a reference that
// itself ends in a label. All flat and bounded.
const CODE_VALUE_RE = new RegExp(
  '(?:\\(\\)|\\([\\w$, ]{0,64}\\) ?=>|[{\\[](?=[\\s"\'{\\]}]|$)|(?:string|number|boolean|unknown|never|void|object)(?=[\\s)\\]}>,;|\\[]|$)'
    + '|[A-Za-z_$][A-Za-z_$.?]{0,127}[(<\\[]'
    + '|[A-Za-z_$][A-Za-z_$?]{0,63}\\.[A-Za-z_$?.]{0,127}?(?:token|password|secret|cookie|api_?key)(?![\\w$]))',
  'iy',
);

/** True when the unquoted text at `start` reads as source code rather than a value. */
export function isCodeValue({ text, start }: { text: string; start: number }): boolean {
  const code = new RegExp(CODE_VALUE_RE.source, CODE_VALUE_RE.flags);
  code.lastIndex = start;
  return code.test(text);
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
  if (word === 'token') return COUNT_OR_FIELD_NAME_RE.test(value);
  return word === 'pwd' && PATH_VALUE_RE.test(value);
}
