# Changelog

## 0.7.12

### Changes

- Version aligned with the 0.7.12 release.

## 0.7.11

### Changes

- Version aligned with the 0.7.11 release.

## 0.7.10

### Changes

- Version aligned with the 0.7.10 release.

## 0.7.9

### Changes

- Version aligned with the 0.7.9 release.

## 0.7.8

### Changes

- Version aligned with the 0.7.8 release.

## 0.7.7

### Changes

- Version aligned with the 0.7.7 release.

## 0.7.6

### Changes

- Version aligned with the 0.7.6 release.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, the extraction from the CMS host into Jini and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Use core-owned command execution and actor contracts instead of coupling runtime imports to CMS.
- Split form update validation into smaller helpers while keeping existing field IDs protected.

## 0.7.2

### Patch Changes

- @jini-ai/cms@0.7.2
- @jini-ai/core@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
- Updated dependencies [873f10c]
  - @jini-ai/cms@0.7.1
  - @jini-ai/core@0.7.1

## 0.7.0

### Patch Changes

- Updated dependencies [3a9fcc6]
- Updated dependencies [8fe045b]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [66bf2d2]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/cms@0.7.0
  - @jini-ai/core@0.7.0

## 0.6.19

### Patch Changes

- Keep the compatibility package in the public 0.6.19 release set with its updated CMS and core dependencies. New consumers should use `@jini-ai/cms/forms`.

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.13

### Patch Changes

- Updated dependencies [7479159]
- Updated dependencies [3feabff]
- Updated dependencies [fddd084]
- Updated dependencies [c31264d]
- Updated dependencies [5634614]
- Updated dependencies [0728914]
- Updated dependencies [6ecbdb2]
- Updated dependencies [63bacc5]
  - @jini-ai/core@0.6.13
  - @jini-ai/cms@0.6.13

## 0.6.12

### Patch Changes

- Updated dependencies
  - @jini-ai/cms@0.6.12
  - @jini-ai/core@0.6.12

## 0.6.11

### Patch Changes

- Updated dependencies [8fe4cb0]
- Updated dependencies
- Updated dependencies
  - @jini-ai/cms@0.6.11
  - @jini-ai/core@0.6.11

## 0.6.10

### Patch Changes

- Updated dependencies [0ca4d2a]
- Updated dependencies [b2f0fa8]
- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [ea8d883]
- Updated dependencies [9098d22]
- Updated dependencies [5a3de86]
  - @jini-ai/cms@0.6.10
  - @jini-ai/core@0.6.10

## 0.2.3 — 2026-10-05

- `submitForm` takes an optional `transaction` port (`SubmissionTransactionPort`): the submission row and its `form.submission.received` event are written inside it, so a failed enqueue rolls the row back instead of leaving a stored submission that never notifies. Dispatch starts only after it commits. Without the port the two writes run back to back, as before.
- Requires `@jini-ai/cms` ^0.5.0 and `@jini-ai/core` ^0.4.1 (the versions released alongside it).

## 0.2.2 — 2026-10-04

- Authored checkbox values (`checkboxValue`).
- `sweepExpiredSubmissionIps` clears form-submitter IP addresses after 90 days.

## 0.2.1 — 2026-10-04

- `@jini-ai/cms` and `@jini-ai/core` are caret ranges (`^0.4.1`, `^0.4.0`) instead of exact pins, so a host on a newer patch of either resolves a single copy without an override.

## 0.2.0 — 2026-10-02

### BREAKING

- Logging uses the canonical core Logger; public calls retain separate required and optional argument objects. The package remains private.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## 0.6.19

- Deprecated in favour of `@jini-ai/cms/forms`; retain the current version and workspace links until the consumer forms switch.

### Compilation

- Align the in-memory event-bus fixture and subscriber test calls with the current CMS argument objects.
- Preserve the rejecting command-gateway mock's `Promise<never>` result so it satisfies the generic executor contract.
- Validate record payloads before catch-all fixture delivery instead of casting generic events; add batch/unsubscribe parity and invalid-payload regression coverage (not run).

### Kernel and bus contracts

- Use core runtime/JSON/ID/time types and `Pick<Logger, 'warn'>`; structured warning error data is passed in argument two.
- Pass notification subscriptions as `{ eventName, handler }` and change-set insertion as `{ record, items }, { event }`.

- Restore independent empty `fieldErrors` defaults for message-only field and
  submission validation errors.
- Validate name updates against the host's reserved-slug policy using the stored,
  immutable slug. Reject before persistence when a policy now reserves that slug.
- Add error-default and reserved-slug update regressions; execution is deferred by owner directive.

## 0.1.0 — 2026-10-01

- Move the unpublished CMS forms extraction and all of its tests into the independent `@jini-ai/cms-forms` package.
- Export form contracts, validation, definition writes, submissions, notification and rate-limit keys from the package root.
- Inject audited command execution through `FormCommandExecutorPort`; retain type-only CMS contract imports.
- Remove the CMS forms export and metadata entry without retaining an alias.
- Add standalone package and product-reference guard tests. Verification is deferred by owner directive.
