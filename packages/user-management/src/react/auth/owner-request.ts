/** The host's single-send request function the owner clients are bound to. Single-send matters:
 * an MFA/passkey proof or a recovery rotation must never be replayed after a lost response. */
export type OwnerRequestOnce = <T>(required: { path: string; init?: RequestInit }) => Promise<T>;

/** Share only the request setup: each client still chooses its route and sends once. */
export function createOwnerJsonPost({ requestOnce }: { requestOnce: OwnerRequestOnce }) {
  return <T,>({ path, input }: { path: string; input: unknown }): Promise<T> => requestOnce<T>({
    path, init: { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input), cache: 'no-store' },
  });
}
