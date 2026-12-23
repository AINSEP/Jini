/**
 * @file The CSRF gate for browser writes.
 *
 * Why on top of a `SameSite=Strict` session cookie: a browser request must prove it came from
 * this origin's own scripts. A browser always sends `Origin` on a cross-origin or POST fetch,
 * and a sandboxed frame's requests carry `Origin: null`, which never matches: the frame must
 * go through the host page. Fetch metadata, when the browser sends it, must agree. This is
 * browser protection, not proof against a client that forges every header; such a client
 * still needs the session cookie.
 */
import { parseExactOrigin } from '../../http-url.js';

/** True only for a browser request whose `Origin` is exactly this server's host.
 *
 * Covered: the `Origin` host and port against `Host`, and `Sec-Fetch-Site` when sent. The scheme is
 * checked only when `expectedScheme` (`"http"` or `"https"`, no colon) is given. TLS often ends at a
 * proxy, so without it an `http` page on this host and port passes if it sends no fetch metadata.
 * Pass the scheme the browser used, not the one of the proxy-to-server hop.
 * @complexity O(1). */
export function isSameOriginBrowserWrite(
  required: { readonly origin: string | undefined; readonly host: string | undefined; readonly fetchSite: string | undefined },
  optional: { readonly expectedScheme?: string | undefined } = {},
): boolean {
  const { origin, host, fetchSite } = required;
  if (!origin || !host) return false;
  if (fetchSite !== undefined && fetchSite !== "same-origin") return false;
  const parsed = parseExactOrigin({ value: origin });
  if (optional.expectedScheme !== undefined && parsed?.protocol !== `${optional.expectedScheme}:`) return false;
  return parsed?.host === host;
}
