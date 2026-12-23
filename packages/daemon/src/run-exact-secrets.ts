/**
 * The host's exact secret values, for failure text. The patterns only know a secret by its shape;
 * these are the values themselves, read at each use so a rotated one is picked up.
 */

/** Host read of the exact values to mask in one run's failure text. Synchronous: status reads use it. */
export type ExactSecretsReader = (required: { readonly runId: string }) => readonly (string | null | undefined)[];

/** One run's bound read. `undefined` means the read failed, so failure text must be left out. */
export type RunSecretsRead = () => readonly string[] | undefined;

/**
 * Key of a lifecycle's text mask, for the drivers in this package. Not exported from the package, and
 * what it holds only returns masked text, never a value.
 */
export const MASK_RUN_TEXT: unique symbol = Symbol('jini.maskRunText');

/** `text` with the run's exact secrets masked; empty when they cannot be read, so none of it is shown. */
export type RunTextMask = (required: { readonly runId: string; readonly text: string }) => string;

export interface MaskingLifecycle { readonly [MASK_RUN_TEXT]?: RunTextMask }

/** Stands in for text that cannot be shown because the host's read failed. */
export const SECRETS_UNREADABLE_NOTE = '[left out: the secrets to mask could not be read]';

/**
 * Binds the host's read to one run. A throwing read (or a result that is not a list) is answered with
 * `undefined` and reported the first time only; it never fails the run.
 * @complexity O(number of secrets) per read.
 */
export function guardedSecretsRead(
  { read }: { readonly read: () => readonly (string | null | undefined)[] },
  { onError }: { readonly onError?: (error: unknown) => void } = {},
): RunSecretsRead {
  let reported = false;
  return () => {
    try {
      return read().filter((value): value is string => typeof value === 'string' && value !== '');
    } catch (error) {
      // Status reads ask again each time: one report per bound run is enough.
      if (!reported) onError?.(error);
      reported = true;
      return undefined;
    }
  };
}

/** Where the longest end of `text` that could be the start of `needle` begins; `text.length` if none does. */
function partialStart(text: string, needle: string): number {
  const first = needle.charAt(0);
  let at = text.indexOf(first, Math.max(0, text.length - needle.length + 1));
  while (at !== -1 && !needle.startsWith(text.slice(at))) at = text.indexOf(first, at + 1);
  return at === -1 ? text.length : at;
}

/** Where a complete `needle` lying across `cut` begins; `cut` when none does. */
function straddleStart(text: string, needle: string, cut: number): number {
  const at = text.indexOf(needle, Math.max(0, cut - needle.length + 1));
  return at !== -1 && at < cut ? at : cut;
}

function secretSpellings(secret: string): readonly string[] {
  return [secret, JSON.stringify(secret).slice(1, -1)];
}

/** Keeps only values that still have a complete or partial spelling in the held text. */
export function heldSecretCandidates(text: string, secrets: readonly string[]): readonly string[] {
  return secrets.filter((secret) => secretSpellings(secret).some((needle) =>
    text.includes(needle) || partialStart(text, needle) < text.length));
}

/**
 * Splits off only the end of a chunk that could be the first part of a secret continued in the next
 * one. A secret already complete stays on one side of the split, so it is masked in one piece.
 * @complexity O(s·m²) worst case for s secrets of at most m characters; `held` stays under m unless
 * secrets overlap each other.
 */
export function splitAtPartialSecret(
  { text, secrets }: { readonly text: string; readonly secrets: readonly string[] },
): { ready: string; held: string } {
  // Redaction also masks the JSON-escaped spelling, so a split one is held too.
  const needles = secrets.flatMap(secretSpellings);
  let cut = Math.min(text.length, ...needles.map((needle) => partialStart(text, needle)));
  for (;;) {
    const earlier = Math.min(cut, ...needles.map((needle) => straddleStart(text, needle, cut)));
    if (earlier === cut) return { ready: text.slice(0, cut), held: text.slice(cut) };
    cut = earlier;
  }
}
