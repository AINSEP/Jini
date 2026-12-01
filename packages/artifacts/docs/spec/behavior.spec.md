Spec ID: SPEC-JINI-ARTIFACTS-BEHAVIOR
Version: 3.0.0
Last Edited: 2026-12-01
Hash: sha256:8551427f53f860bbc6c34891d7abbc306598248060e2089ee7d5506d0ac99515
spec_mode: reverse_spec


# Behavior contract: artifacts

## Manifest precedence and bounds

- WHEN resolving a manifest, the store shall use a non-null supplied manifest before the inferrer. IF neither supplies a truthy manifest, THEN it shall reject. Empty default taxonomy shall refuse kind/renderer/export membership.
- WHEN validating, the validator shall accept null as no manifest, require nonempty exports, enforce taxonomy membership and preserve export order without deduplication.
- The validator shall bound kind/renderer at 64 characters, title at 200, source context ID at 128, paths at 260, supporting paths at 128 items and serialized metadata at 16384 UTF-8 bytes. It shall reject absolute drive/POSIX paths, NUL, `..` substrings and `.` segments. These are lexical checks, not filesystem containment.
- WHEN stamping, the sanitizer shall use version 1, default status `complete`, fallback title equal to entry, preserve string `createdAt`, and refresh `updatedAt` unless preservation is requested. Timestamp strings are not parsed or validated.
- WHEN parsing persisted JSON, the parser shall require version 1 and return null on validation, parsing or serialization failure. Direct validation can throw on non-JSON metadata such as cycles/BigInt.

## Store

- WHEN creating, the in-memory store shall validate and decode before replacing the name's map entry. It shall default to UTF-8 and sort list results by descending `updatedAt` string. It shall neither copy returned records/bytes nor impose storage quotas.

The package supplies no renderer, execution sandbox, publication workflow, disk artifact store, retry or request-idempotency service. Retired helpers are recorded in [w2-042](../../../../development/cut-log/w2-042.md).

Evidence: manifest/store source and retained source tests, read without execution.
