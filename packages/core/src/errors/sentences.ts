/**
 * @file Relation 1 of the error catalog: the plain words for one error code (what failed, what to
 * do next) with its HTTP status. One definition per code.
 *
 * This is the only module a feature's `*.sentences.ts` file may import, and the admin bundle
 * imports those files, so this module imports nothing: no error class, no server code.
 * Class-to-code bindings live in `bindings.ts`, which is server-side.
 */

/** Who may read a sentence's words: any caller, or only one authorised for the operation. */
export type SentenceAudience = 'anyone' | 'authorized';

/** The plain words for one error code. English source text; `{name}` placeholders only. */
export interface ErrorSentence {
  /** HTTP status at a route boundary. */
  readonly status: number;
  readonly retryable: boolean;
  /** What failed. */
  readonly message: string;
  /** What to do next. */
  readonly action: string;
  readonly audience: SentenceAudience;
}

/** One feature's sentences. Every code starts with the set's `domain` prefix. */
export interface ErrorSentenceSet {
  readonly domain: string;
  readonly codes: Readonly<Record<string, ErrorSentence>>;
}

/** Options of {@link interpolateSentence}. */
export interface InterpolateSentenceOptions {
  /** Values for the `{name}` placeholders. A placeholder with no value is left as written. */
  readonly params?: Readonly<Record<string, string | number>>;
}

const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9_]{0,31})\}/g;

/**
 * Fills a sentence's `{name}` placeholders. Used by the server for the English wire message and by
 * a client after translating the source text. A placeholder with no value stays as written.
 * @complexity O(text length).
 */
export function interpolateSentence(required: { text: string }, optional: InterpolateSentenceOptions = {}): string {
  const params = optional.params ?? {};
  return required.text.replace(PLACEHOLDER, (whole, name: string) => (Object.hasOwn(params, name) ? String(params[name]) : whole));
}
