/** Bind authenticated request readers to a host's own request storage. Missing values are wiring errors. */
export function bindAdminRequestAuth<R extends object, P, K>(required: {
  principal(required: { response: R }): P | undefined;
  credentialKind(required: { response: R }): K | undefined;
  missingPrincipal: string;
  missingCredentialKind: string;
}, _optional = {}) {
  return {
/**
 * Read the principal `requireAdminSession` attached to this request. Route
 * handlers under `/api/admin` call this instead of re-parsing the cookie.
 * Throws if called on a request that didn't pass through
 * `requireAdminSession` first — a wiring bug, not a runtime auth outcome.
 */
    getAuthedPrincipal: (response: R, _optional = {}): P => {
      const principal = required.principal({ response });
      if (!principal) throw new Error(required.missingPrincipal);
      return principal;
    },
/**
 * Read HOW the current request authenticated (SPEC-006 REQ-08). Route families that must stay
 * out of reach of a machine credential call this and refuse anything but `"session"` — the
 * spec-level rule that an API key can never mint, issue, or revoke another API key, which is what
 * keeps key issuance from being a privilege-escalation primitive.
 *
 * Throws if called on a request that didn't pass through `requireAdminSession` first — a wiring
 * bug, not a runtime auth outcome (same contract as `getAuthedPrincipal`).
 */
    getAuthedCredentialKind: (response: R, _optional = {}): K => {
      const kind = required.credentialKind({ response });
      if (!kind) throw new Error(required.missingCredentialKind);
      return kind;
    },
  };
}
