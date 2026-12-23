/** The same fallback wording for a live process exit and saved legacy diagnostics. */
export function processExitNotice(resumable: boolean): string {
  return resumable
    ? 'The run stopped unexpectedly. You can continue it.'
    : 'The run stopped unexpectedly. You cannot continue it.';
}
