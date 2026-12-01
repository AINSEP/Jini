/**
 * @file Relation 2 of the error catalog: "in this scope, this error class means this code".
 * Bindings are grouped by scope, ordered, and many-to-many on purpose: one class can mean different
 * codes in different scopes, two classes can share a code, and one class can carry several codes
 * through a discriminant. Server-side: a bindings file imports the feature's error classes, so the
 * browser never imports it (the words live in `sentences.ts`).
 */

/** Any error class, whatever its constructor takes. */
export type ErrorClass = abstract new (...args: never[]) => Error;

/**
 * Which words a binding publishes:
 * - `own-message`: the error's own message. Correct only when every construction site builds that
 *   message from fixed text and the caller's own input.
 * - `fixed`: this text instead, for a class whose kind is safe to name but whose message is not.
 * - `sentence`: the catalog sentence for the code, with optional values for its placeholders.
 */
export type ErrorText =
  | { readonly mode: 'own-message' }
  | { readonly mode: 'fixed'; readonly text: string }
  | { readonly mode: 'sentence'; readonly params?: (required: { error: Error }) => Readonly<Record<string, string | number>> };

/** One class means one code. */
export interface ClassErrorBinding {
  readonly error: ErrorClass;
  readonly code: string;
  readonly text: ErrorText;
  /** Recovery guidance for the model, appended after the message. */
  readonly guidance?: string;
  /** The fixed label this class is logged as. Never read from the value: a class name is text. */
  readonly label?: string;
}
/** One class carries several codes; `codeOf` picks one, and only a value in `codes` is accepted. */
export interface DiscriminantErrorBinding {
  readonly error: ErrorClass;
  readonly codes: readonly string[];
  readonly text: ErrorText;
  readonly label?: string;
  readonly codeOf: (required: { error: Error }) => string | undefined;
}
export type ErrorBinding = ClassErrorBinding | DiscriminantErrorBinding;

/** The bindings of one scope, in the order they are tried. First `instanceof` match wins. */
export interface ErrorScope {
  readonly scope: string;
  readonly bindings: readonly ErrorBinding[];
}
