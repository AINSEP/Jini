## 0.7.70

- Cancel a staged file transfer promptly when the source stops sending data and remove the partial file.

- Report engine liveness from event and process activity.

- Recognize exited Linux children before their parent collects them. Shutdown polling no longer waits for those processes, and sidecar discovery stops returning their daemon records.

- Send a saved group a single approved email or SMS in resumable batches.

- Record helper exits with start and stop information. Apps can pass an observability port to runProgram or use startProcessTrace with an existing launcher. MCP sessions can read a fresh traceparent for each request. Trace reads and span exports include result and reasonCode while retaining existing outcome fields. AI traces identify recovered and terminal failures.

- Schedule individual messages with durable withdrawal and fresh host approval at each step.

- Preserve offline model choices, avoid eager platform command setup, and keep the bundled delete hook self-contained.

- Filter an app file list to a single target OpenCode build.

- Record ownership of temporary launch directories and remove abandoned directories at daemon startup when the process identity can be checked.

- Share process measurements and fallback reporting without loading host adapters or changing the process entry point.

- Add Responses provider tool turns and allow hosts to include a supported retired agent ID in their inventory. Export attachCliSession for replay and cleanup of terminal streams.

- Allow explicit helper programs in macOS sandbox profiles.

- The shared secret shape covers more `sk-` key types. A new root key file and its folder are flushed to disk. The history secret scan considers every path a file's contents had. OpenCode's personal tool approval applies alongside the person's existing permission rules. An MCP server passed to the agent harness can be marked `hostGated` when the host asks about its tools itself.

- Share a muted Chromium instance across browser tests with automatic teardown.

- Add optional approval-gated SMS delivery with durable claims and terminal receipts.

## 0.7.65

- Payment card numbers are now masked in recorded tool results, run failures, native tool events and saved tool history, while email addresses, phone numbers and ids stay readable. A card is also masked when its expiry date or security code follows it, and very long JSON results no longer overflow the card scan. New: `redactStandaloneCardNumbers` for this stricter card check (`redactCardNumbers` behaves as before), the `redactCards` redaction option, and `createHelperProcessSupervisor` to restart a helper process with backoff and a retry limit.

- `typescript` is no longer listed as an optional peer of `integrations`, nor `tsx` of `platform`, so packagers that copy optional libraries leave them out. Nothing to add: the source check in `./webhooks/site/seal-aad-invariant` takes the TypeScript module from the caller, and `tsx` is used only when `platform` runs from its own TypeScript source.

- Stop the child processes of a timed-out or cancelled metadata probe, including helpers started by probes that share the host's process group.

- `@jini-ai/core/primitives` exports `exponentialBackoffMs`, used by the retry delays in these packages. Delays are unchanged.

## 0.7.62

- Add `@jini-ai/platform/fs/guarded-reader/windows`. Windows has no no-follow open flag, so descriptor reads were always refused there. Pass `createWindowsGuardedReaderFilesystem` as the reader's filesystem to enable them.

- Add an opt-in process tree CPU watcher to the process entry point. Hosts can use it to report progress during silent runs and stop it when the engine exits.

- Stopping a launched agent, or losing its host, now also ends the processes its tools started in their own process groups, such as test runners and their workers.

## 0.7.58

- `windowsSystemTool` is exported from the package root, so hosts can resolve a Windows system tool under `System32`.

- Refuse a vault archive whose entries would share a label in one group while preparing it, before the host commits anything.

## 0.7.51

- A file lock left empty by a process that was killed while creating it is now reclaimed after 60 seconds, also with `staleMs: Infinity`. Before, it blocked the store for good.

- A file lock whose new file cannot be read back for a moment (Windows can refuse with EPERM) is now removed and taken again, instead of the caller waiting on its own lock until it times out.

## 0.7.50

- `openBrowser()` no longer lets a command-line program exit before the result arrives. The bounded confirmation timer now keeps the process running until the launcher settles or the wait expires.

- Add a Node-only helper for opening HTTP and HTTPS URLs in the default browser on Linux, macOS, and Windows.

## 0.7.49

- Export the settings type of the SMTP mail transport from `@jini-ai/platform/mail/smtp`.

- Flush the directory after creating a key file on filesystems that support directory synchronization.

- Allow mail ledgers to retain a bounded, cleaned provider failure message alongside its code. For the SQL adapter, add the nullable error message column and opt in on both the ledger and retention pass.

## 0.7.48

- `describeReportedError` now keeps a redacted tail of a failed program's stderr with its exit code and signal, and `ProgramFailure` carries `exitCode` and `signal`. A diagnostics export also redacts a log's tail before cutting it, so a secret split at the cut is no longer exported in part.

- `sampleProcessPrivateMemory` on macOS now reads the physical footprint straight from the kernel through one `osascript` call instead of `top`, which took about two seconds. The figure is the same kind (not RSS). A process owned by another user now reads `null`.

- `@jini-ai/platform/installer` now installs ZIP releases as well as tar.gz, with the same limits and path checks. Encrypted entries, links, special files, ZIP64, methods other than stored and deflate, duplicate names and headers that disagree with the central directory are refused. Also new: `runnable: false` for a release whose required file is data, `unpackedSize` for the free-disk check, `bytesNeeded` on the `disk_full` error, and `removeInstallLeftovers` to clear the folders an interrupted install or download left behind.

- Update HTML parsing and serialization to parse5 8.1.1.

- - The confirmation card for a new external MCP connection shows the ID read-only; a changed ID was always refused.
  - `removeDirectoryTree` no longer blocks the event loop while it restores write permission on a large tree.

## 0.7.47

- A media file is no longer left half written when a write fails, for example on a full disk, and replacing a file can no longer destroy the old one. Backups skip the temporary files used while writing.

- The local object store no longer leaves a partial file, or destroys the old one, when a write fails.

- The `error` of an `execFileBuffered` result now types `code`, `killed` and `signal`, which Node already sets on it, so callers no longer cast to read why a command failed.

- New `@jini-ai/platform/http/public-image`: `fetchPublicImage` downloads a public https image with every redirect and connection checked, a size and time limit, and the type read from the first bytes (PNG, JPEG, GIF, WebP). Refusals are `PublicImageError` with a code and a plain sentence.

- Add `StorageFullError` (507, `INSUFFICIENT_STORAGE`, free and needed MB) and `assertFreeDiskSpace` in `@jini-ai/platform/fs`. `DatabaseDiskSpaceError` now extends it; its name, code, status and message are unchanged. `StorageFullError` also takes an optional `cause`, and `freeBytes` may be omitted when unknown; the message then leaves it out.

## 0.7.29

- Fix S3 request body typing for DOM and Node `RequestInit` with `exactOptionalPropertyTypes`. Assign the body only when present, preserving the request behavior (#117).

- Publish authored examples for email template commands and the web page reader.

- The package installs `parse5` and its HTML-to-Markdown libraries. Only the parsing entries load them.

## 0.7.6

### Changes

- Improve subprocess failure reporting and simplify guarded filesystem operations.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add shared mailer resolution, sealer failure contracts, credential storage, and tool catalogs behind injected host ports.
- Always report the effective mail provider, clean up root-key temporary files on failure, and preserve literal dollar text in refusal messages.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1

## 0.7.0

### Minor Changes

- c393010: Publish the A2 mail seams: platform exposes `toPluginHttpClient`, `fromPositionalMailer`,
  `toPositionalMailer` and `createProviderMailer`; agent-plugins exposes
  `createMailContributions`, `createMailCatalog`, `createMailConfiguration`,
  `createMailSelection` and `createHostMailer`.

  Hosts inject `parseSetup` and their credential-label policy. The legacy raw-only
  `parseMailAdaptersFile({ raw }, optional)` call remains supported through a local
  validation boundary, preserving declared setup validation and v1/v2 descriptors.
  Provider-status and credential-save factories also require host wording and catalog
  provenance so a second host supplies its own navigation without changing the first host's bytes.

### Patch Changes

- 699b478: Expose six type-only contract areas in core and retain existing type exports. Reconcile card contracts with the complete UI presentation shapes so hosts can wire package objects without cross-package type imports.
- Updated dependencies [8fe045b]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0

## 0.6.23

- Security hardening.

# @jini-ai/platform

## 0.6.22

- `readReviewedFile` and `reviewedFileIdentity` for file reads tied to a reviewed identity. SigV4 signs mixed-case headers correctly.

## 0.6.19

- File locks: a dead holder recorded on this machine under another hostname spelling (macOS `name.lan` / `name.local` / `name`) is reclaimed when it was taken in this same kernel boot (its recorded boot id, or for a record without one, an `acquiredAt` after this boot began), so a never-ageing (`staleMs: Infinity`) lock a killed process left no longer wedges every later acquisition. Other hosts, unrecorded boots and live owners are still never evicted. `@jini-ai/platform/fs/file-lock` re-exports `readBootIdentity` and `BootIdentity` for host process ports.

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.15

### Minor Changes

- Add optional `now` and opaque per-install `settings` to `MailAdapterCreateContext`, inherited by
  `MailProviderModule.create`. Export `createMailAdapterContext` from `@jini-ai/platform/mail` so hosts
  can supply a live real clock and fresh empty settings at composition time while legacy direct
  create calls remain compatible. Provider modules retain ownership of settings validation.

- Add opt-in plugin source suffix exclusions and test-file inclusion. Explicit allow-paths and their ancestors now override name exclusions, while excluded descendants and suffix exclusions still skip. Default packing stays unchanged when the new options and conflicting allow/name rules are absent.

  Export ResponseLimitExceededError with limitBytes from platform/fetch-with-timeout and the platform root. Guarded response-text overflow throws this RangeError subclass; invalid caps keep plain RangeError and existing truncation behavior is preserved.

  Accept jsdom 26 and 27 as optional CMS peers alongside 25; media uses DOM APIs shared across these versions.

- Add `createDeadlineSignal` and `DeadlineSignalOptions` to `@jini-ai/platform/fetch-with-timeout`
  and the root entry. Compose a tool's remaining wait budget with optional caller cancellation,
  subtract elapsed time through an optional start time and clock port, and clamp remaining time to zero.

- `createDeadlineSignal` accepts an optional cancellable `wait({ ms, signal })`
  timer port alongside its existing clock port. It now returns `{ signal, dispose }`;
  rc.1/rc.2 consumers must destructure the signal and call `dispose()` in `finally`.
  Disposal cancels the pending wait and detaches parent listeners without aborting the
  returned signal. Deadline expiry and parent cancellation also release resources;
  parent abort reasons and elapsed-budget accounting are preserved.

## 0.6.13

### Patch Changes

- 5634614: Add vendor-neutral email sender contracts, source discovery and template preparation to the mail
  surface, with a universal `@jini-ai/platform/mail/senders` entry. Add the Forms sender to
  `@jini-ai/cms/forms/email-sender`, deriving tokens from stable field IDs, resolving authorized submissions and
  permitted recipients, and configuring sender-owned email actions through an injected guarded writer.
  Delivery planning and production readiness remain host responsibilities.
  The dedicated sender entry requires the optional platform peer at ^0.6.15; the existing Forms
  entry continues to load without platform installed.
- 0728914: Engine guard clean-up (`pnpm guard` 106 -> 0): layer, subpath-isolation and module-state findings fixed by moving
  shared contracts to their owners instead of reaching across domains. Additive public API: `@jini-ai/core/filesystem`
  (guarded-reader contracts), `useFetchQueryScope` from `@jini-ai/ui` fetch-query (per-provider query scope),
  `@jini-ai/chat/react` re-exports of the accepted-input, run-state and agent-plugin chat-state helpers. The Claude
  filesystem probe cache in `@jini-ai/agent-runtime` is instance-owned. No behaviour change intended; host-facing
  breaks are listed in `owner-store-to-server` and `guard-host-ports`.
- 26bd2d2: Expose the mail engine through `@jini-ai/platform/mail`: host contracts, redacted
  provider diagnostics, permission-aware domain reads, sender verification, delivery
  policy wrapping, the purpose-gate predicate, provider resolution and status caching.
  Retain existing exports and keep credential binding, persistence and product policy
  in host-supplied ports.
- c14aeb4: Add optional fetch injection, bounded/strict UTF-8 response text reading, text consumption within the fetch timeout scope, and descriptor-based guarded file reads. Existing defaults and positional fetch signatures remain unchanged.

  Add an opt-in details overload to readFetchResponseText with retained-byte metadata, bounded-prefix truncation, and abortable reads with prompt cleanup. fetchTextWithTimeout now races every body read against its timeout, so an injected transport whose body ignores the abort signal still times out.

- Updated dependencies [7479159]
- Updated dependencies [c31264d]
- Updated dependencies [0728914]
- Updated dependencies [6ecbdb2]
- Updated dependencies [63bacc5]
  - @jini-ai/core@0.6.13

## 0.6.12

### Patch Changes

- platform: `listProcessUsage()` RSS/CPU sampler for macOS, Windows and Linux; `@jini-ai/platform/secrets` adds `sealWithPassphrase`/`openWithPassphrase` (portable passphrase envelope for encrypted exports); internal mail engine contracts, provider-error redaction, domain reads and per-provider delivery wrapper (not yet exported).
  - @jini-ai/core@0.6.12

## 0.6.11

### Patch Changes

- Tool inputs apply a sole near-miss and declared input aliases; plugin-load outcomes are reported; `web_fetch` reads SVG/JS as text; `content_read` suggests its resource first; the browser falls back to system Chrome.
- `./node` file-tree projects with revision undo and a React-free `./session`; `./html` gains a non-throwing region scan and pure region edits; async atomic writes in platform.
- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11

## 0.6.10

### Patch Changes

- e16a907: Preserve page-reader emphasis, raw Markdown text and inline-code whitespace; cap HTML before synchronous conversion.

  The library projection retains its definition-list, fenced-code language, q/kbd, explicit hard-break and compact GFM table serialization. Ordinary text remains unescaped.

- b63cb5f: Add an explicit child-environment omission helper that reports dropped key names without exposing values, including case-insensitive matching for Windows hosts.
- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10

## 0.5.10 — 2026-10-22

- 2026-10-22: Mail: sender-identity resolver, payload hash covers the full delivery, rate-limit fixes, console preview; coverage.

- `./mail`: email provider contract v1. `MailProviderModule` (id, credentialKeys, capabilities incl. rate limit, optional Svix-style feedback parser, `domainRequirements`/`domainStatus` → shared `DomainRequirement`) on the shared `createProviderRegistry`; `smtp` + `console` built-ins; explicit `mail.provider.{transactional,bulk}` setting with `initialMailProviderSetting` (keeps the effective provider on first boot; console/none = `unconfigured`) and `computeMailStatus`. `createMailDeliveryPolicy`: attachments/bulk-unsubscribe (RFC 8058) refusals, suppression by lane (hard bounce = all, complaint = bulk), test redirect/capture mode, per-provider token bucket with reserved transactional capacity, atomic reserve → send → mark ledger with an `unknown` outcome. `createMailFeedbackIngest`: body cap, unverified rate limit, rotating secrets, (provider, event) inbox dedup, one suppression writer. Breaking (unimplemented ports only): `MailSuppressionRepoPort` scopes are `all|bulk` keyed by lane; `MailSendDedupRepoPort` deprecated for `MailSendLedgerPort`. Additive: `MailerSendResult` failure `unknown`/`retryAfterMs`, feedback `eventId`/`recipient`.

## 0.5.9 — 2026-10-16

- `fs`: best-effort directory fsync, so Windows site creation stops failing with EPERM (87720117).
- `./web` fetch default window is 20,000 characters so one result fits an MCP budget (939300e3).

## 0.5.8 — 2026-10-15

- SECURITY: the guarded HTTP client forwards only `accept`, `accept-language` and `user-agent` on a cross-origin redirect (4de69b67). It used to strip only Authorization/Cookie, so custom credential headers (`x-api-key`, `X-Shopify-Access-Token`, …) followed a redirect to another origin. Same-origin hops keep all headers.
- `./web` page fetch applies `maxChars` to the readable text, not the raw HTML (0625844e): raw HTML uses the fixed 1,000,000-char parser ceiling, and the result says `truncated: true` when cut. A page with a large script/style head no longer returns almost no text.

## 0.5.7 — 2026-10-14

- The asset cache's optional `undici` load moves behind `asset-cache.adapter.ts` (64eafe35); injected dispatchers, DNS validation and the MODULE_NOT_FOUND message are unchanged. No API change.

## 0.5.6 — 2026-10-13

- `undici` and `hast-util-from-parse5`, `hast-util-to-mdast`, `mdast-util-to-markdown`, `mdast-util-gfm-table` (with `parse5`) are now optional peers instead of dependencies. Only `./web` needs the HTML/Markdown set; only the default `createAssetCacheDispatcher` needs undici, loaded lazily (a missing peer throws `AssetCacheError` 500; a host-supplied dispatcher needs none). Hosts using those must list the packages themselves.
- New `./asset-cache` subpath (node) exporting the asset cache without the root barrel.
- New universal `./secrets/credential-sets/contracts` leaf (vault contracts without the vault runtime); `@jini-ai/db` 0.3.4's SQL vault repo imports it.

## 0.5.5 — 2026-10-13

- New narrow subpaths for the existing OS helpers: `./command`, `./process`, `./toolchain`, `./proxy-env`, `./shell`, `./child-environment`. Importing one loads 1-2 modules instead of the root barrel's 181 (incl. undici). The root still exports everything; no signature change.

## 0.5.4 — 2026-10-12

- Removed unused exports: `SecretsVaultService.commitPrepared`, `VaultCommitPreparedInput`, `VaultCopyInput.targetRevisions`, the pre-vault `InMemoryVendorCredentialSetRepo` and `buildVendorCredentialAad`. No known consumer; prepared records are committed through the vault repository's `put`/`applyBatch`.

## 0.5.2

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.5.1).

## 0.5.1 — 2026-10-04

- `./secrets` exports the canonical site-key names (`SiteKeyHandle`, `FixedSiteKeyKeyring`, `UnusableSiteKeyError`, `SiteKeyFileAlreadyExistsError`, `parseSiteKeyHex`, `fingerprintSiteKeyHex`, `inspectSiteKeyMaterial`, `revealSiteKeyMaterial`, `generateFileSiteKey`, `deriveFromSiteKey`, `deriveSigningSecretFromSiteKey` and the matching types). Every `RootKey*` name stays exported as a `@deprecated` alias of the same binding, to be removed on or after 2026-11-01. Additive: no behavior or signature change.

## 0.5.0 — 2026-10-02

### BREAKING

- Use canonical core ports and platform ./net and ./fs/file-lock. Analytics and trash moved to their domain packages; credential scope and durable filesystem contracts changed.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## 0.7.44

- A rejected `runProgram` now exposes the last 8 KiB of the program's stderr as `stderr` on the original promise. The rejection reason is unchanged.

- New `./object-store` (node): `createLocalFsObjectStore({ rootDir })` and `createLocalFsObjectStoreProvider()` — the default `local` provider for `@jini-ai/core/object-store`. Path formula `join(rootDir, key)`, byte-identical to cms `LocalFsBlobStore`; atomic `ifAbsent` via `wx`; keys escaping the root are refused.

### Compilation fixes

- Omit an absent guarded HTTP abort signal to satisfy the canonical request contract.
- Import the mail adapter's HTTP port from core primitives and type the key-rotation test
  fake against `KeyringPort`, preserving its assertions and behavior.

### Breaking domain extraction

- Remove `./analytics` and the analytics root namespace; import the standalone `@jini-ai/analytics` package.
- Remove `./trash` and the trash root namespace; import `@jini-ai/cms/trash`.
- Move both capabilities' behavior tests with their source; platform retains only generic OS/transport capabilities.

### Shared platform primitives

- BREAKING: HTTP primitive types now come from `@jini-ai/core/primitives`; guarded HTTP exports
  `GuardedClock` with `nowMs()` and `timeoutSignal({ timeoutMs })`. Mail uses the kernel clock.
  Analytics primitive declarations also come from core. Add core as a regular dependency.
- BREAKING: address classifiers move from asset-cache.ts to `./net`; `isPrivateAddress` and
  `expandIpv6` take `{ address }`. The root IP-classifier export points to the canonical module.
- Add `./fs/file-lock` async/sync token-and-inode-owned locks sharing one stale decision.
  Durable JSON retains its lock budgets, user copy, read/quarantine behavior and JSON bytes.
- BREAKING: the synchronous atomic filesystem seam owns descriptors and exposes open/sync/close/
  lstat as well as existing mode/rename/remove effects. Add file and directory fsync and owned-temp
  failure cleanup; move `tempName` into argument two as an optional token factory with the native pid.UUID default. Add async file/JSON
  writers, secret-mode verification, optional symlink refusal, and sidecar newline/parent support.
  Durable JSON delegates to the canonical writer, retains its temp layout/new-file mode, and gains
  exclusive temp creation, cleanup on failure, and directory fsync.
- Add exported `defaultPlatformMessages` with host replacement seams. Egress refusal and invalid
  root-key recovery warnings use neutral defaults. Keyring source-permission flags and derivation
  formats are unchanged. Tests and builds are deferred by the owner.

- Security defaults: purpose-gated mail validates runtime modes at composition; only explicit local mode bypasses readiness. Root-key adapters require an injected environment reader and explicit fallback/generation booleans. Fresh inspection/reveal also require that reader. Existing wire derivation is unchanged.

- Guarded HTTP restores per-socket inactivity timeouts. Requests accept explicit
  `idleTimeoutMs`, with `timeoutMs` retained as its legacy alias and the historical
  `connectTimeoutMs` policy ceiling applied per socket. Optional `totalDeadlineMs`
  bounds DNS, all redirects and decoded body reads independently; it is off by default.
  Idle failures retain `Error("request timed out after …ms")`; explicit deadline failures
  use `FetchTimeoutError`. Slow but progressing transfers are no longer cut off by
  an implicit total deadline. Verification is deferred by owner directive.

### Integration finish pass

- Complete Node runtime metadata for every export, the filesystem barrel, and additive root
  namespaces for `./http/guarded`, `./mail`, `./mail/smtp`, `./fs`, `./fs/guarded-reader`,
  `./fs/durable-json`, `./analytics`, `./trash`, `./secrets`, `./secrets/credential-sets`,
  and `./secrets/testing`. No version change or dependency addition.
- BREAKING (new extraction APIs): native factories and transport/memory constructors take `{}`;
  keyring `activeKey`, mailer `capabilities`, clock/random methods and durable JSON `read` take
  `{}`. SMTP transport `sendMail` takes `{ mail }`; the native nodemailer payload remains
  behind `NativeSmtpTransport`. Analytics/trash policy errors take `{ message }` and optional
  `{ cause }`. Existing legacy root functions retain their compatibility signatures.
- Reconcile the export-map contract test and remove application names from analytics fixtures.
  Verification of this finish pass is deferred by owner directive.

- Add privacy analytics ingest with required HKDF context and privacy policy, injectable hash/hook seams, and a recent-hit memory sink.
- Add trash write/sweep orchestration with required retention/entity policy, reentrant transaction ports, host scheduler, record-store adapter, and optional follow-ups in arg 2.
- Add `./fs` with mode-preserving atomic file/JSON writes, narrow env-text transforms, and strict lexical containment; keep all existing filesystem exports unchanged.

- Add guarded outbound HTTP with injected DNS, pinned transport, clock, policy, and required user agent. Reuse existing address validation and timeout errors. Preserve redirect refusal and response-byte contracts.
- Add mail contracts, a purpose/readiness gate, delivery capability checks, and an optional SMTP subpath over a host-supplied transport/module; no new dependency.
- Add contained and bounded file readers with caller-owned deny rules/limits, and durable JSON file operations with injectable filesystem, time, liveness, sleep, randomness, and notices.
- Convert the unpublished secrets surface to required-object/optional-object signatures; preserve pinned derivation, AAD, ciphertext, and envelope bytes.

## 0.4.0

### Minor Changes

- Add `./secrets` with AES-256-GCM sealing, root-key ports, explicit env/file and fixed-key
  adapters, HKDF helpers, and root-key validation, status, reveal, and exclusive generation.
  Env names, key paths, and HKDF salts are caller-supplied, with no defaults. New seals require
  AAD; opening historical ciphertext without AAD remains supported. The ciphertext envelope
  and derivation labels are preserved and covered by pinned vectors.
- Add `./secrets/credential-sets` with generic vendor credential records, repository contracts,
  the stable v1 AAD builder, and a memory repository. Add `./secrets/testing` with ephemeral and
  fixed root-key adapters and the memory repository. Existing exports and dependencies are unchanged.

## 0.1.2

### Patch Changes

- Add top-level `main`/`types` fields alongside the existing `exports` map. A consumer on
  TypeScript's classic `moduleResolution: "node"` (node10) — which ignores `package.json#exports`
  entirely — could not resolve this package's types at all (`TS2307: Cannot find module`) even
  after the previous exports-map fix restored `require()` at runtime; type resolution and runtime
  resolution are separate algorithms. Verified against a real external consumer (whose
  tsconfig uses this legacy resolution mode): adding these two fields, with its tsconfig completely
  unchanged, made the error disappear. Also fixes absolute-path `require()` (distinct from a bare
  specifier, which already worked) for the same reason — `main` was previously absent.

  Purely additive: every modern resolver (Node's own runtime `exports` resolution, TypeScript's
  `bundler`/`node16`/`nodenext`) prefers `exports` over `main`/`types` when both are present, so
  this changes nothing for a consumer already on a modern resolver.

## 0.1.1

### Patch Changes

- Add a `"default"` export condition to every published package's `exports` map — every one of
  them lacked it, which meant `require()` failed with `ERR_PACKAGE_PATH_NOT_EXPORTED` for any
  CommonJS consumer (found via a real external integration attempt; Node needs `require(esm)`
  support, i.e. Node >=22.12, for this to resolve).

  `@jini-ai/agent-runtime`:

  - **New**: `RuntimeBuildOptions.permissionMode` (`'bypass' | 'restricted'`) lets a caller opt a
    run OUT of the auto-approve-every-permission-prompt flag every def with one
    (`bypassPermissions` / `--yolo` / `--dangerously-skip-permissions`) previously pushed
    unconditionally, with no way to turn it off. Omitting it keeps today's default (bypass)
    behavior unchanged.
  - **New**: `ClaudeStreamEvent`, `CopilotStreamEvent`, and `QoderEvent` are now real exported
    discriminated unions instead of `Record<string, unknown>` — a real external consumer guessed a
    nonexistent field name (`event.text` instead of the actual `event.delta`) against the old
    untyped sink and silently lost every streamed token with no compile or runtime error.
  - Fixed a doc/implementation mismatch in `claude-stream.ts`: the module doc claimed `tool_result`
    events carry `{ tool_use_id, content, is_error }`; the actual emitted shape is
    `{ toolUseId, content, isError }`.

  `@jini-ai/daemon`: `AgentExecutorRunInput.permissionMode` forwards the new
  `RuntimeBuildOptions.permissionMode` through to `buildArgs`, so a host can actually reach the new
  opt-out from the daemon's real run-input surface, not just from `@jini-ai/agent-runtime` in
  isolation.

  `@jini-ai/agentic`: `setAtPointer` no longer throws on a malformed (e.g. missing leading `/`)
  `updateDataModel` path — degrades to a no-op like its sibling `getAtPointer`, matching this
  package's own "a bad binding must not crash the renderer" contract. That path is agent-authored
  wire data with no error boundary above it in any host, so the uncaught throw could unmount an
  entire chat UI from ~40 bytes of malformed input.

  `@jini-ai/chat-react`: a local (client-resolved) A2UI button action is no longer a silent no-op —
  `A2uiSurfaceCard` now surfaces the resolved value. New `ExtEventErrorBoundary` confines a
  `kind: 'ext'` event group's renderer to its own card instead of letting a render/effect-phase
  throw from agent-controlled content unmount the whole chat root (there was no error boundary
  anywhere in this package or its hosts before this).
