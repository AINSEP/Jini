/** @file The rule for a name from code: whether assigned text reads as a fixed label. Here so that
 * the walk over a thrown value can check an error's name without reaching the exporters' rules. */
import { redactSecrets } from './redact.js';

export interface ExportNameOptions {
  /** Values the host knows to be secret. */
  readonly exactSecrets?: ReadonlyArray<string | undefined | null> | undefined;
}

const NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,127}$/;
/** The pieces of a CamelCase name, each with at most a short number, as in `Utf8` or `OAuth2`. */
const WORD_PIECE = /[A-Z]+(?![a-z])\d{0,3}|[A-Z]?[a-z]+\d{0,3}/g;
const VOWEL = /[aeiouy]/i;
const CONSONANT_RUN = /[bcdfghjklmnpqrstvwxz]{5}/i;

function isWord(piece: string): boolean {
  const letters = piece.replace(/\d+$/, '');
  // An all-capitals piece is an acronym, which is short; a long one is a key.
  const longest = /^[A-Z]+$/.test(letters) ? 6 : 20;
  return letters.length >= 3 && letters.length <= longest && VOWEL.test(letters) && !CONSONANT_RUN.test(letters);
}

/** A long name such as `ConditionalCheckFailedException` is mostly words, with at most two scraps.
 * A key or a hash breaks into many short scraps, or has digits where no name would. */
function readsAsWords(part: string): boolean {
  const pieces: string[] = part.match(WORD_PIECE) ?? [];
  if (pieces.join('') !== part || part.replace(/\D/g, '').length > 4) return false;
  const words = pieces.filter(isWord);
  return words.length >= 2 && pieces.length - words.length <= 2 && words.join('').length >= part.length * 0.65;
}

/** Long digit runs and long mixed runs are ids and keys, unless they read as words. A date in a model
 * name passes. */
function looksRandom(part: string): boolean {
  if (/^\d+$/.test(part)) return part.length > 8;
  const long = part.length >= 24 || (part.length >= 10 && /\d/.test(part));
  return long && !readsAsWords(part);
}

/** `value` when it fits `pattern`, holds no secret and no part of it looks random. */
export function safeLabel(value: unknown, pattern: RegExp, { exactSecrets = [] }: ExportNameOptions): string | undefined {
  if (typeof value !== 'string' || !pattern.test(value)) return undefined;
  if (value.split(/[_.:/-]/).some(looksRandom)) return undefined;
  return redactSecrets({ input: value }, { exactSecrets }) === value ? value : undefined;
}

/** A name from code, such as an operation, error type or code, job or tool. No spaces or slashes. */
export function exportSafeName(value: unknown, options: ExportNameOptions = {}): string | undefined {
  return safeLabel(value, NAME, options);
}
