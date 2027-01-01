## 0.7.70

- Keep native member and analytics operations out of browser startup. Use portable timers and POSIX path checks when inspecting backup projections and connection declarations.

- Keep masked tool diagnostics and matching HTTP references, mark rejected calls as failed and signal store close failures. Bound interrupted reply recovery, show draft slugs as text and guard term and newsletter edits against stale versions.

## 0.7.66

- Member delete, disable and enable, export revoke, and newsletter subscription create and import no longer wait for a prompt nobody can answer. They now set `confirmationNeedsDelegate` beside `requiresConfirmation`: an executor with an `ExecutionDelegate` asks as before; one without runs the call, and `applyApprovalPolicy` shows the one card for a class the host asks for (and takes over the delegate's question, so there are never two).

## 0.7.65

- Preserve saved tool grants. Ask before sending subscription confirmations, managing member access, and deleting shared exports.

## 0.7.64

- `members_request_magic_link`, `newsletter_send_test` and `newsletter_resend_confirmation` are now declared as publications and show a confirmation card before anything is sent. A declined, expired or abandoned card sends nothing, and an unattended run is refused. Host action: `members_request_magic_link` and `newsletter_resend_confirmation` now need `approvalToolHandler` in their registration deps and the assistant surfaces passed to the builder. A host that does not supply them gets a `..._NO_CONFIRMATION_CHANNEL` refusal from those two tools and nothing is sent. `newsletter_send_test` uses the approval port the delivery tools already require.

## 0.7.63

- Copied error details now say when the error happened.

  - An assistant answer failure records `time` on its failure event and keeps it through save and reload. Older saved failures show no time.
  - Sign-in (`LoginDependencies`) accepts `redactionOptions` for the host's versions and redaction rules.
  - Skills, publish, owner recovery and media picker notices are stamped when the error is caught. Hosts that wrap `describeFailure` must forward the new `time` argument.
  - New optional `now` clock inputs let a host or test fix the time.

## 0.7.62

- Faster module loading: the large `exports` maps now use wildcard patterns. The same subpaths resolve to the same files, and private modules stay unimportable. Tools that enumerate `exports` keys directly will now see patterns.

## 0.7.59

- Creating or importing a newsletter subscription now says when the mail provider refused the confirmation message (`delivered: false` / `undelivered`, with the provider's error code).

## 0.7.58

- Keep memory controls, consent script paths, observability actions, and user forms usable in narrow admin views.

- Resending a newsletter confirmation now answers delivered false when the provider refused it or the subscription is not pending.

- Stop a restart, a credential metadata write and a webhook save when their run was cancelled while they were waiting.

- Report a site that holds more key grants than the limit, instead of listing no keys for it.

- Show a title and a retry action when the users or members list fails to load.

## 0.7.50

- The mail page and template editor are styled again. `@jini-ai/user-management/react/mail/email.css` now covers the `email-*` classes those views render, so hosts that mount them should import it. In `@jini-ai/admin`'s `screens/email/email.css`, the flat-panel, field-width, error and disabled-button rules no longer depend on a wrapper class that was never rendered, and rules for classes the screen does not render are gone.

- A two-step sign-in attempt whose saved secret cannot be read now counts toward the attempt limit, like any other failed attempt.

- Attaching a key that would pass the per-site limit is now refused, so a site can no longer reach a state where none of its keys can be listed. The `list` failure passed to `attachedPolicy.report` now carries its `error`.

- Carry attribution from trusted write channels into post and taxonomy history, member removal, and content events. Older writes with no attribution stay unknown.

## 0.7.49

- Report attached key read failures separately from missing grants, and retain safe credential storage errors and their causes.

- Explain when a saved authenticator cannot be read and point the person to a recovery code or passkey.

- When purging a user, keep a frozen access policy and its permissions if another access key still references it.

- A stored or typed name with an underscore, a capital or a dot (an email template field, a form answer key, a provider or plugin id) no longer crashes the screen that shows it. These names now pass through `agentHandleSegment` before becoming part of an agent handle. Names that were already valid keep the same handle.

## 0.7.48

- Tag new pagination cursors for the list that issued them and reject cursors tagged for another list. Existing untagged cursors can still resume pagination during an upgrade.

- Storage, Database and Email screens now match the other admin screens. Storage has a section label and description, even spacing between cards and plain lists. "Plan migration" and "Use this provider" look like buttons. The mail views have a stylesheet: import `@jini-ai/user-management/react/mail/email.css` once.

- Show the password length rule when creating a user and use the server minimum in the form.

- Keep email and username drafts open and explain how to reload when someone else has changed the user.

- Preserve a confirmed campaign pause while the in-memory send pipeline checks for remaining deliveries.

- Purging a user now removes the frozen permission snapshot policies that belonged to that user's API keys. The Members screen can load members past the first page with "Load more". Finishing a newsletter send no longer overwrites a pause, and deprecating, reactivating or tombstoning a content type now reports a version conflict when another edit committed first.

## 0.7.47

- Members can be created and re-enabled: admin routes `memberCreateRoute` and `memberEnableRoute`, the `enableMember` write, and the `members_enable` agent tool.

- Lay out the authenticator, recovery codes and passkey forms: labels sit above their inputs, fields and buttons are spaced, and buttons carry the primary, secondary or danger class. All three cards use `jini-card`.

## 0.7.44

- Add `@jini-ai/core/recoverable-lazy`. ui-kit and the user-management screens bind it to React, so their behaviour is unchanged.

- Validate host-initiated owner password resets before asking the host to back up the database.

- Raw routes that answer their own 5xx after the failure was recorded now reach the client unchanged, with one incident record instead of two. New export: `markOwnedRouteAnswer`.

- Recover stale admin page and tab imports with a guarded reload, and apply the guard to the browser passkey adapter.

## 0.7.20

- Align the package version with the 0.7.20 release. No API changes.

## 0.7.19

- Align routine edit confirmations with the updated plugin policy.

- Document the Kysely install required by the opt-in SQL adapters.
- Keep `@jini-ai/ui-kit` an opt-in peer for `/admin/react`, so backend installs do not pull in React.

# Changelog

## 0.7.6

### Changes

- Harden member sign-in and admin authentication error handling with safe responses.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Expand reusable identity, mail, newsletter, subscription, and consent services with host ports and named options.
- Compare saved versions for subscription and consent updates, honor cancellation after password hashing, and retain all newsletter send identifiers.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1

## 0.7.0

### Patch Changes

- fedca02: Add the entries `@jini-ai/agent-plugins/lifecycle/host-tools` and `@jini-ai/agent-plugins/lifecycle/mail`. `@jini-ai/user-management` declares `@jini-ai/oauth` as an optional peer. The new entries are empty for now; their contents arrive in later releases.
- Updated dependencies [8fe045b]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [39cf677]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [1cf0306]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0
  - @jini-ai/ui@0.7.0
  - @jini-ai/admin@0.7.0
  - @jini-ai/agentic@0.7.0
  - @jini-ai/ui-kit@0.7.0

## 0.6.22

- Owner recovery: hashed single-use recovery codes, atomic reset and revoke, rate limited (`issueRecoveryCodes`, `recoverOwner`, `resetOwnerPassword`), and hidden password input for the reset command.

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.13

### Patch Changes

- 0a2b903: Share accessible eye toggles across React credential fields, including multiline question answers,
  CLI overrides, provider keys, login, new users, password resets, and source configuration. Preserve
  autofill protection, translated toggle names, agent handles, and secret-answer redaction. Hidden
  source environment blocks keep names visible and stored values masked until explicitly revealed.

  Chat and user-management require `@jini-ai/ui ^0.5.7` for the new `SecretInput` and `SecretTextarea`
  exports. Release UI 0.5.7 (or adjust those peer floors to the actual release containing these exports)
  with these consumers; older UI versions cannot satisfy their imports. Hosts supply `.jini-secret`,
  `.jini-secret-toggle`, and `.jini-secret--multiline` visual rules.

- Updated dependencies [7479159]
- Updated dependencies [c31264d]
- Updated dependencies [0728914]
- Updated dependencies [6ecbdb2]
- Updated dependencies [63bacc5]
  - @jini-ai/core@0.6.13

## 0.6.12

### Patch Changes

- @jini-ai/core@0.6.12

## 0.6.11

### Patch Changes

- Pure email sign-in challenge primitive (member auth, shard A).
- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11

## 0.6.10

### Patch Changes

- 82ed2d3: Members requires FetchQueryProvider. Await the authoritative roster refresh before reporting a completed disable, and restore settlement rationale beside the keyed panel/loading logic.
- ea8d883: Preserve successful member-disable state and detail when the follow-up roster read fails.
- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10

## 0.3.4 — 2026-10-22

- 2026-10-22: Named-argument identity guards, optional translate with a custom Users hook, cancellation kept across confirm-to-run, coverage.

## 0.3.3 — 2026-10-13

- Accept UI ^0.5.0 for the chart contract extraction.

## 0.3.1 — 2026-10-08

- Absorbs the first host's Users/Members owner/self protections, reset handling and host ports (a319c44f).

## 0.3.0 — 2026-10-05

### BREAKING

- `PrincipalKind` adds `"member"` (a host's public-site sign-up). New `principalKindMayExercisePermission({ kind, permission })`: `authorize()` checks it right after the disabled-principal check, so a member is denied every operator permission (reason `principal_kind_denied`) even when a `*` grant reaches it, and the last-owner guard never counts a member as the remaining owner. Exhaustive switches over `PrincipalKind` need the new case.
- Permission migrations are registered explicitly at composition: `registerPermissionMigration`/`listPermissionMigrations` (an import-time module singleton) are replaced by `createPermissionMigrationRegistry({}, { migrations })`, seeded with the built-in pairs, and `migrateDeprecatedPermissionGrants` takes the explicit `deps.migrations` list.

### Changed

- `seedIdentity` grants `role.manage` to the built-in admin policy, so an admin runs Roles & Permissions. `user.manage` stays owner-only and the grant-exceeds-issuer clamp is unchanged. Already-seeded workspaces are reconciled by the host.

### Fixed

- `describePeopleError` ignores inherited `Object.prototype` keys (an error code of `"constructor"` or `"toString"` resolved to that member instead of the message or fallback).
- Internal `@jini-ai/core` and `@jini-ai/ui-kit` dependencies are caret ranges (`workspace:^`) instead of exact pins.

## 0.2.0 — 2026-10-02

### BREAKING

- Canonical package replaces the retired identity surface; user tools live in ./server, primitive ports come from core, and session lifetime and tenancy are configurable.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## 0.6.19

### The built-in admin role holds role.manage

- `seedIdentity` grants `role.manage` to the built-in admin policy (owner decision, 2026-10-05), so a
  fresh workspace's admin runs Roles & Permissions. `user.manage` stays owner-only. The issuer clamp
  (`GRANT_EXCEEDS_ISSUER`) is unchanged. Already-seeded workspaces are not revisited by the seed; a
  host reconciles them (e.g. a built-in-role grant applied at boot).

### Site members are barred from operator permissions

- Add `"member"` to `PrincipalKind` for a host's public-site sign-ups. `authorize()` now denies a
  `member` principal every permission with reason `principal_kind_denied`, ahead of any grant
  (including the owner wildcard). The rule is one exported function,
  `principalKindMayExercisePermission({ kind, permission })`, so a later decision can relax it in one
  place. Owner counting for the last-owner guard skips barred kinds. Existing kinds are unaffected.

### BREAKING: permission migrations are an explicit registry

- Remove the module-singleton `registerPermissionMigration`/`listPermissionMigrations`. Create a
  registry with `createPermissionMigrationRegistry({}, { migrations })` at the composition root
  (seeded with the built-in pairs; `register` keeps the overwrite-by-`from` semantics) and pass
  `migrations: registry.list({})` to `migrateDeprecatedPermissionGrants`, which now requires it.
  Which pairs exist no longer depends on module import order.

### Compilation fixes

- Import the consolidated tab-strip barrel (requires the UI peer to export that
  entry) and use the timestamp argument object.
- Complete policy fixtures, preserve concrete spy signatures, and check optional
  roster entries and tool inputs without weakening assertions or public types.
- Preserve the required policy name in the React fake when optional updates
  omit it or supply `undefined`; add a regression case for that behavior.

### Breaking architecture boundaries

- Export identity registration composition from `./server`; generic wiring uses core rather than CMS.
- Replace local runtime and catalog types with core contracts; ID generation uses a zero-argument getter.
- Make `IdentityRepos.transactions` and registration transaction/token ports required.
- Add `sessionTtlMs` and replaceable authentication messages options; preserve the 30-day default. Invalid lifetimes raise RangeError before persistence. Sessions retain required workspace scope because repositories require it.
- Merge the job-specific test configuration into the existing config and rename its setup file.

- Remove specification identifiers from admin safety errors and direct-grant tool text; authorization and ownership checks retain their behavior.

- Reject reserved wildcard registration with a typed validation error and converge
  interrupted seeds using only unconstrained, unscoped permission rows.
- **BEHAVIOR CHANGE:** Guarded authorization mutations and migration fan-out require
  a shared identity transaction port and fail closed when it is absent. Add a
  transactional memory adapter; migration failures roll back all prior additions.
- Validate complete tool schemas eagerly and implement JSON Schema `minLength`
  using raw Unicode code points. Whitespace counts toward length; unsupported
  schema shapes fail before input inspection. Preserve not-found grant errors and
  the `principal_disabled` reason for unknown principals, with corrected documentation.

- **BREAKING:** Rename the package and folder to `@jini-ai/user-management` and
  `packages/user-management`, reflecting users, members, roles, permissions,
  grants and authentication. No alias is provided; runtime entry points, public
  symbols, argument conventions and version remain unchanged.

- Integrate the universal root, Node `./server`, browser `./react` and
  `./react/testing` entries with matching runtime metadata and complete barrels.
- Add Login, Users, Roles and Members screens, controller hooks, browser DTOs,
  injected transport/refresh ports and generalized in-memory React testing ports.
  Branding, translations, navigation and query scope remain host inputs.
- Declare optional React/React DOM, UI, admin and agentic peers and development
  dependencies; route browser suites through jsdom and preserve headless guards.
- Reconcile agent handles, query mutation input/options, async actions, settlement
  generations, tabs and translated placeholders with dependency API conversions.
  The fake roles port preserves optional permission resource scope.
- **BREAKING:** Existing public identity functions, constructors and scalar port
  methods use required argument objects and a separate optional argument object.
  Hashing uses `hash({ password })` and `verify({ hash, password })`; memory
  repositories use `new InMemoryPrincipalRepo({}, { initialRows })` (and the
  corresponding shape for the other repository constructors).
- **BREAKING:** Optional user/policy fields, request metadata and authorization
  resource context move to the second argument. `seedIdentity` requires explicit
  `input.ownerUsername`; clock and ID ports receive `{}`.
- **BREAKING:** `AuthServiceDeps` requires `SessionTokenPort`; `NodeSessionTokens`
  retains the 32-byte hex bearer and SHA-256 digest. `Argon2PasswordHasher` requires
  an injected `loadBinding`; `loadArgon2Binding({})` adapts the optional native peer.
- **BREAKING:** Domain controller ID actions use named targets: user grants/email
  use `{ principalId }`, role saves use `{ roleId }`, policy saves/form/writes use
  `{ policyId }`, permission removal uses `{ policyId, policyPermissionId }`, and
  member row-state lookup uses `{ id }`. React event/setter callbacks are preserved.
- Preserve public export names, catalog values, migration pairs, hashing costs,
  error messages and React framework callback signatures. No version bump.

## 0.1.0 — 2026-10-01

Initial additive identity package, with universal records/ports/permissions and a Node server entry for authentication, sessions, authorization, grants, operator administration, hashing, seeding, migrations, memory repositories, and independent tool metadata/input parsing. Existing source entry points and consumers are migrated separately.
