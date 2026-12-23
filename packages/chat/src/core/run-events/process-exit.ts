/** The same fallback wording for a live process exit and saved legacy diagnostics. */
export function processExitNotice(resumable: 'yes' | 'no' | 'unknown' = 'unknown'): string {
  if (resumable === 'unknown') return 'The run stopped unexpectedly.';
  return resumable === 'yes'
    ? 'The run stopped unexpectedly. You can continue it.'
    : 'The run stopped unexpectedly. You cannot continue it.';
}
