/** Resolve on each call so SSR-created stores work after hydration. Property access can throw
 * when site data is blocked; both cases leave the caller's own fallback policy in charge. */
export function browserStorage(_required: Record<string, never>, { scope = 'local' }: { scope?: 'local' | 'session' } = {}): Storage | null {
  try {
    if (scope === 'session') return typeof sessionStorage === 'undefined' ? null : sessionStorage;
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
