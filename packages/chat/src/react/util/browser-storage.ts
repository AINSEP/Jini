/** Resolve on each call so SSR-created stores work after hydration. Property access can throw
 * when site data is blocked; both cases leave the caller's own fallback policy in charge. */
export function browserStorage(_required: Record<string, never>, _optional: Record<string, never> = {}): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
