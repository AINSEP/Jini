Spec ID: SPEC-JINI-ARTIFACTS-STATE
Version: 3.0.0
Last Edited: 2026-12-01
Hash: sha256:cc96ad8e934e7b95ec3744653215cfda519d0b46a3f6a485f2aa0caffcdcfc52
spec_mode: reverse_spec


# State contract: artifacts

## Reference store

`createInMemoryArtifactStore` creates an independent empty map. Name is the key; create is overwrite, get is nullable, list returns current records sorted by manifest update string. No delete, event subscription, persistence, transaction, TTL, capacity bound or shutdown API exists.

Manifest lifecycle labels `streaming`, `complete`, `error` are accepted data, not a guarded transition machine. Consumers can overwrite a completed record with streaming/error content. Creates are not request-idempotent: timestamps refresh and no request key is stored.

Records, manifests and byte arrays are returned by reference; TypeScript readonly annotations do not freeze runtime values. A consumer that needs snapshot isolation must copy them. Process exit loses all records.

Retired stream/scanner state is recorded in [w2-042](../../../../development/cut-log/w2-042.md).

Evidence: `src/store.ts` and retained source tests, read without execution.
