/** @file The injected transport used by admin route groups. */

/**
 * How an admin route group talks to its backend.
 *
 * Implementations must throw `AdminApiError` on a non-success response so panels can rely on one
 * error shape regardless of which transport is wired. A transport that throws its own error type
 * silently breaks every panel's `instanceof` check.
 */
export interface AdminTransport {
  /**
   * @param path Route-group-relative path, always starting with `/` (`/users`, `/media/abc`).
   *   The base is the transport's concern — a route group that embeds a base is not portable to
   *   a host that mounts the admin API somewhere else.
   * @param init Standard `RequestInit` plus an optional success observer. A transport that is not
   *   HTTP-backed may ignore fields it cannot honour, but must respect `method` and `body`.
   * @throws {AdminApiError} on any non-success response.
   */
  request<T>(requiredArgs: { readonly path: string }, optionalArgs?: RequestInit & {
    /** Called only on success with the response metadata, after parsing and before resolving.
     *  Reading ETag here lets route adapters send If-Match without duplicating transport logic. */
    readonly onOk?: (args: { readonly response: Response }) => void;
  }): Promise<T>;
}
