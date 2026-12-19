# Credentialed HTTP

The approved extraction scope is credential-origin binding, HTTP authentication and redacted
results. Storage, sealing/AAD, workspace authorization, plugin discovery and human confirmation
are host responsibilities. There are no default plugin loaders, repositories or audit sinks.

```ts
const result = await makeCredentialedRequest(
  { deps: { resolver, httpClient, schemeRegistry, audit, clock },
    input: { workspaceId, label, method: "POST", url } },
  { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) },
);
```

`CredentialResolverPort.describe` returns metadata without decrypting. `resolve` returns
plaintext only inside the service. Implement both methods with the same workspace/label lookup.
`HttpClientPort` must enforce SSRF protection on every DNS/redirect hop, bounded response reads,
and credential stripping on cross-origin redirects; this module checks the initial saved origin.

`schemeRegistry.load({ workspaceId })` is required, including for hosts with no custom schemes
(return `[]`). `parseCredentialSchemesFile({ raw })` validates schema-v1 rule data and
`detectSelfDescribingAuthScheme({ token, rules })` applies first-prefix-match precedence.
The registry adapter owns trust, duplicate rules across contributions, and filesystem loading.
Self-describing schemes win over Basic; Basic wins over Bearer.

`probeCredentialConnection({ connection, url, schemes, httpClient })` performs one GET and
returns only `"ok"` (2xx), `"refused"` (401/403), or `"unavailable"` (transport failure or other
HTTP status). It sends no body, refuses redirects, and imposes a 10-second timeout and total
deadline. An explicit `method` is accepted only when it is `"GET"`; other methods and malformed
URLs throw value-free `CredentialedRequestValidationError`s. The caller owns plugin trust and
must resolve the declared probe URL under the saved base origin before calling this primitive.

`verifyCustomCredential({ deps, input }, { path: "/user" })` sends a bounded, redirect-refusing GET
to the trusted relative path on the saved origin (or its root by default). A successful response
only verifies the credential when the same endpoint rejects a second GET without Authorization
with HTTP 401 or 403. Public successes and redirects are inconclusive (`unreachable`). The audit
records the credentialed attempt only. An authenticated HTTP 401 or 403 still reports `invalid`
with the existing authentication diagnostic.

`audit.record` receives only label, host, method, status, request-body byte count and time.
Transport failures use status zero. Credential lookup/shape failures occur before transport and
retain their error behavior without an outbound audit entry. The audit adapter must not throw.

Optional `errorPolicy` recognizes and rethrows the host's egress refusal class. Its description
must be safe server-side diagnostics. Other transport messages are redacted before exposure.
Optional `diagnosticMapper({ diagnostic, status })` maps the neutral 401/403 facts to a host
remedy/issuer contract. There is no default tool id or issuer singleton. A Basic-auth hypothesis
appears only on Bearer 401, never 403. The host must preserve diagnostic authenticity/identity
when its recovery mechanism depends on that property.

All new public functions take a required object and at most one optional object. Bodies and
extra headers belong in argument two. No package version changed. Runtime/type/build/package
verification is pending by owner directive.

Transport contract: core `HttpClientPort.send({ request }, { redirect? })` receives the complete
request, including optional body, in argument one. Import the contract from
`@jini-ai/core/primitives`. Error constructors take `{ message }` and optional `{ options }`
for Error causes; message text is preserved.

Audit adapters implement `record({ entry })`; the entry DTO keeps its optional egress-refusal
field. `ConsoleCredentialedRequestAuditLog` requires `{ prefix, log }`, and calls `log({ line })`.
The line format and in-memory entry shape remain unchanged.

### Bounded signed uploads

`sendCredentialedOnce` uses an injected strict HTTPS guard and explicit byte
limits, deadline, and abort signal. Pass a string for UTF-8 or supply bytes as a
`Uint8Array` or a single-use async iterable of byte chunks. The request checks
the saved target before reading the source, then resolves the credential only
after the guard pins the peer. Custom signers receive a copy of the canonical
message and return only headers approved by the guard's `authHeaderNames`.

The upload is sent once. A failed connection can leave the remote outcome
unknown. A deliberate resubmission requires a fresh source and authorization.
