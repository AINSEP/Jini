/** Keep diagnostics host-only and worded consistently across command and manifest inspection. */
export function ignoredInputExample({ id, reason }: { id: string; reason: string }): string {
  return `${id}: input example ignored — ${reason}`;
}
