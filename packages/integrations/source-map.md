# Integrations extraction provenance

## Vendor credential vault compatibility

`src/vendor-credentials/vault-adapter.ts` already owns the reusable sealed-record
mapping, scoped reads, hint redaction, compatibility defaults and revision-aware
account-label updates. The original host's
`apps/website/src/features/vendor-credentials/__tests__/vault-adapter.unit.test.ts`
characterization cases now live in
`src/vendor-credentials/__tests__/vault-adapter.compatibility.test.ts` and use
Vitest, an independent owner key and injected metadata parsers. Recovery metadata
preservation remains covered without importing the host's policy implementation.
The host retains its service composition and policy integration tests.

The existing `@jini-ai/integrations/vendor-credentials/vault-adapter` export,
universal runtime entry and API baseline are reused; its legacy TypeScript
resolution mapping is now declared alongside the other credential entry points.

## EXTRACT-S9 credential tools

`src/credentialed-http/tools/` owns credential-save/create/rotate/plugin-card orchestration,
request/DELETE preflight, metadata projections, username/file-write helpers and the saved-reference
picker. Host vocabulary, policy, rendering and persistence implementations are required ports.
Production imports use defining relative integrations modules and core only.

Source: the original host repository commit `94c9bb85c78cc8bf7858ee40f1ba5b27cc419b46`:

- `apps/website/src/features/custom-credentials/tool-registrations.ts`: 29 named closure declarations,
  including the owner-authorized F1 DELETE caller-safe validation repair.
- `apps/website/src/features/custom-credentials/credential-copy-tool.ts`: six closure declarations.
- `apps/website/src/features/custom-credentials/credential-tool-host.ts` and
  `credential-tool-operations.ts`: local consumer contracts.

The frozen four-test closure check is re-homed under `tools/__tests__/contracts-closure.test.ts`
with unchanged assertions/regexes and directory-local reads. Original rationale is preserved except
actual N1-rejected consumer names and the N1/N2 source header, which are neutral in code; exact
original source paths remain here and in the host's EXTRACT-S9 report. Strict optional-property type
adaptations and the value-free hint projection retain model/card bytes and I/O counts.
