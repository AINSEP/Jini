/** Observable effects retained by the runtime failure-classification contract. */
export interface RunRetrySideEffectState {
  cancelRequested?: boolean;
  userVisibleOutputSeen?: boolean;
  toolCallSeen?: boolean;
  artifactWriteSeen?: boolean;
  liveArtifactSeen?: boolean;
}

/** Signal termination is resumable only before any visible output or tool call.
 * This marks a later run as safe to resume; it never schedules an automatic retry.
 */
export function resumableFromProcessExit(
  { signal }: { readonly code: number | null; readonly signal: string | null },
  { sideEffects }: { readonly sideEffects?: Pick<RunRetrySideEffectState, 'userVisibleOutputSeen' | 'toolCallSeen'> } = {},
): boolean {
  return signal !== null && !sideEffects?.userVisibleOutputSeen && !sideEffects?.toolCallSeen;
}
