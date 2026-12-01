/** Scheme or protocol-relative URLs already carry their own authority. Keep this lexical
 * check: URL parsing would accept a different set of persisted SEO references. */
const ABSOLUTE_URL_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;

export function isAbsoluteUrl({ value }: { value: string }): boolean {
  return ABSOLUTE_URL_PATTERN.test(value) || value.startsWith("//");
}
