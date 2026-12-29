/**
 * @module known-free-call
 * A host's own knowledge that ONE call costs nothing and deletes nothing, so it needs no approval
 * card. Only host application code supplies the predicate: no tool annotation, input field or
 * setting stands in for it.
 */

export interface KnownFreeCallInput {
  /** The tool's own name, as its server lists it. */
  readonly toolName: string;
  /** A copy of the call's input; changing it does not change what is sent. */
  readonly args: Readonly<Record<string, unknown>>;
  /** Which server: two servers may list the same tool name. A personal server is `personal:<name>`. */
  readonly connectionId: string;
}

/** Return exactly `true` only for a call that is free and harmless. It must answer synchronously. */
export type KnownFreeCall = (call: KnownFreeCallInput) => boolean;

/**
 * Anything but exactly `true`, including a throw, keeps the card.
 * @complexity O(1) plus `ask`.
 */
export function answersKnownFree(ask: () => unknown): boolean {
  try {
    const answer = ask();
    // An untyped async predicate is not an answer; its rejection must not end the process.
    if (answer instanceof Promise) answer.catch(() => {});
    return answer === true;
  } catch {
    return false;
  }
}

/**
 * Asks the host about one call. No predicate means not known free.
 * @complexity O(n) in the input size, to copy it, plus the predicate.
 */
export function isKnownFreeCall({ predicate, call }: { predicate: KnownFreeCall | undefined; call: KnownFreeCallInput }): boolean {
  return predicate !== undefined && answersKnownFree(() => predicate({ ...call, args: structuredClone(call.args) }));
}
