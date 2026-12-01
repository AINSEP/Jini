Spec ID: SPEC-JINI-ARTIFACTS-ERRORS
Version: 3.0.0
Last Edited: 2026-12-01
Hash: sha256:1337b66424f403ff9733218d44a1b8113c11dc0e4dca85ee9e7c7e5ea6b08c55
spec_mode: reverse_spec


# Error contract: artifacts

| Class / code | When produced | Caller action |
|---|---|---|
| `ArtifactManifestRequiredError` / `ARTIFACT_MANIFEST_REQUIRED` | Resolver has no truthy explicit/inferred manifest | Supply a manifest or working inferrer |
| `ArtifactManifestInvalidError` / `ARTIFACT_MANIFEST_INVALID` | Resolver's manifest fails validation | Correct reported field/taxonomy |
| `{ ok: false, error: string }` | Manifest validation failure | Return a field-level validation response; no stable field code exists |
| `null` | Persisted manifest is corrupt/stale; record absent | Treat as no usable manifest/record |
| Native serialization/codec/port exception | Cyclic/BigInt metadata, byte decoding or injected callback failure | Correct input; do not assume successful mutation |

The error constructors and details are listed in `api.spec.md`. The store supplies no HTTP mapping, automatic retry or publication workflow. Retired guard errors are recorded in [w2-042](../../../../development/cut-log/w2-042.md).

Evidence: `src/store.ts`, `src/manifest.ts` and retained source tests, read without execution.
