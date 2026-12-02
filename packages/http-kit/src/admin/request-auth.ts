/** Bind authenticated request readers to a host's own request storage. Missing values are wiring errors. */
export function bindAdminRequestAuth<R extends object, P, K>(required: {
  principal(required: { response: R }): P | undefined;
  credentialKind(required: { response: R }): K | undefined;
  missingPrincipal: string;
  missingCredentialKind: string;
}, _optional = {}) {
  return {
    /** Read the principal through the injected storage reader without copying or reparsing it.
     * The host must authenticate and populate storage first; a missing value throws the host's
     * wiring-error message, rather than returning an authentication decision. */
    getAuthedPrincipal: (response: R, _optional = {}): P => {
      const principal = required.principal({ response });
      if (!principal) throw new Error(required.missingPrincipal);
      return principal;
    },
    /** Read the credential kind unchanged through the injected storage reader.
     * The host owns the kind vocabulary and all admission rules. Missing storage throws the
     * injected wiring-error message, under the same contract as the principal reader. */
    getAuthedCredentialKind: (response: R, _optional = {}): K => {
      const kind = required.credentialKind({ response });
      if (!kind) throw new Error(required.missingCredentialKind);
      return kind;
    },
  };
}
