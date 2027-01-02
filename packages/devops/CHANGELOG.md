## 0.7.71

- List `opencode-ai` and `@opencode-ai/plugin` in the capability manifest as packages that `@jini-ai/agent-harness/opencode` wraps, and say that `@jini-ai/agent-harness` loads no engine.

## 0.7.70

- Report agent runner exceptions through the host error reporter and attach the run trace when supplied. Keep public job summaries and failure markers unchanged.

- Continue and Retry keep working after a rerender of the same conversation. A failed Connect clears once a key is saved another way, and a key the provider refuses with 401 is said in plain words: the probe routes now answer `providerStatus`. A host with no API chat mode can set `byokRuntime.keySaved` so the API row reads "Key saved". The gap trailer may carry a note: `JINI GAP: <text>`.

- Keep native member and analytics operations out of browser startup. Use portable timers and POSIX path checks when inspecting backup projections and connection declarations.

- Export ensureSiteCopyId through the share preparation entry point.

- The publishing history shows each run's date and time in the viewer's own time zone, not as a raw UTC timestamp. Pass `viewerTimeZone` to `HistoryTab` to choose the zone.

- Match structured rationale removals against committed rewordings in the same file and return stale entries.

- Add updated and dropped import outcomes and a retryable finishImport call to free a staging slot after a copy update or discard.

- The workflow check reports explicitly marked setup steps that hide failures with `continue-on-error: true` or a shell fallback such as `|| true`.

- Compare host Oxlint findings against a temporary trusted base checkout with location-independent keys.

- Expose ensureSiteCopyId from site share preparation for hosts.

## 0.7.68

- `capabilities.json` no longer stores the word-rarity score of each blocking phrase, which depended on every row and made any two changes to exports conflict. `loadCapabilities()` computes it and returns the same entries as before. A reader of the raw JSON file no longer finds `guardPhrases`; use `loadCapabilities()`.

## 0.7.66

- Member delete, disable and enable, export revoke, and newsletter subscription create and import no longer wait for a prompt nobody can answer. They now set `confirmationNeedsDelegate` beside `requiresConfirmation`: an executor with an `ExecutionDelegate` asks as before; one without runs the call, and `applyApprovalPolicy` shows the one card for a class the host asks for (and takes over the delegate's question, so there are never two).

- Add `dns_replace_nameservers` and the `DnsRegistrar` port (`planNameserverChange`, `applyNameserverChange`). A host supplies `registrarFor` (its registrar adapter and saved credentials) and `approvalToolHandler`; with no adapter the tool returns manual steps. No registrar adapter ships with this release.

- Adds the `skills_check_update` and `skills_update` assistant tools and the `GET`/`POST` `skills/:toolId/update` admin routes.

## 0.7.65

- Preserve saved tool grants. Ask before sending subscription confirmations, managing member access, and deleting shared exports.

- Update the workspace Electron runtime to 45.8.2 and require that version or a compatible newer version for the optional desktop adapters.

- Carry the adapter's normalized run ID into deployment history when it accepts a deploy.

- `typescript`, `eslint`, `@typescript-eslint/parser` and `eslint-plugin-sonarjs` are now optional peers, so installing the package no longer installs them. Apps that run the source checks must add them: `typescript` for `jini-first` and `./host-checks/ast`, and all four for the complexity checks in `./host-checks` (and `jini-host-checks`) and for `./generated-app-checks`. A missing library is reported by name.

- Distinguish publishing history that is unavailable from history that has no entries.

- `@jini-ai/core/primitives` exports `exponentialBackoffMs`, used by the retry delays in these packages. Delays are unchanged.

- Regenerate the capability manifest.

## 0.7.64

- Let an assistant navigate an open calendar, select a visible item and show or hide a source through the host page bridge. The command reports success after the calendar draws the requested change. Include the calendar command in the shipped tool inventory.

- Support host-defined calendar item kinds with names, colours, and independent visibility. The host can classify workspace items, save kind visibility, and expose those preferences to the assistant.

## 0.7.63

- The CI workflow check follows YAML aliases and merge keys, and names the workflow and job when it cannot read them.

- The CI workflow guard treats `bash setup.sh` (and `sh setup-<name>.sh`) as setup, not as a check.

- Regenerate the capability manifest for the agent-runtime shell parser dependency.

- Copied error details now say when the error happened.

  - An assistant answer failure records `time` on its failure event and keeps it through save and reload. Older saved failures show no time.
  - Sign-in (`LoginDependencies`) accepts `redactionOptions` for the host's versions and redaction rules.
  - Skills, publish, owner recovery and media picker notices are stamped when the error is caught. Hosts that wrap `describeFailure` must forward the new `time` argument.
  - New optional `now` clock inputs let a host or test fix the time.

## 0.7.62

- Faster module loading: the large `exports` maps now use wildcard patterns. The same subpaths resolve to the same files, and private modules stay unimportable. Tools that enumerate `exports` keys directly will now see patterns.

- Add a host `exportWarnings` check to the static site exporter (for example, routes that will not work on a static host). Its warnings reach the export status, the publish outcome, the assistant tool result and card, and the admin result cards. They never block. `consentWarning` is unchanged.

- Server log buffers take `redact`, `decode` and `maxMessageLength` and can be subscribed to; log files take `redact`; `readLogFileEntries` and `readStructuredLogRecord` are added. New: `createJsonConsoleLogger`, `createLocalIncidentReporter`, `createForwardingIncidentReporter`, `asyncRoute`, `addNullable`, `allowedOriginsFor`, `toAgentPluginToolId`, `confirmationChoiceInterrupt`, `createConfirmationDelivery`, `parseWhyCommentsDiff` and the lost-comment helpers. `extractPostPlainText` takes `maxChars` and `spacing`; `planMessageFork` takes `limits` and `buildForkSeed` a `sourceHref`. Defaults are unchanged.

## 0.7.61

- Tool policies now allow by default instead of refusing every call until a host opts in.

  - `daemon.db.inspect`, `daemon.db.verify` and `daemon.db.vacuum` run by default and are no longer marked
    host-only (pass `exposeToModel: false` to mark them). `denyAllDaemonDbPolicy` switches them off.
  - Page actions (`createFrontendCapabilityRegistrations`, `createFrontendControl`) are allowed by default.
    Capabilities that ask for confirmation or in-page approval still ask.
    `denyAllFrontendCapabilityPolicy` switches them off.
  - `deploy.publish` is allowed by default and asks a person before it publishes.
    `denyAllDeployPublishPolicy` switches it off; a host that passes its own policy is unaffected.

## 0.7.59

- Let owners explicitly identify one unassigned signing-date field when finalizing a PDF. Review the claimed field and supplied date on the signing approval card.

## 0.7.58

- `jini-host-checks duplicate-tools` (and `findDuplicateTools` in `@jini-ai/devops/host-checks`) fails an app's CI when it declares its own command for something Jini already ships, listing every duplicate. Exceptions need a reason.

- The site import refusal for too many entries now names the host's configured `maxFiles` cap instead of always saying 2,000.

- Disable sign-in links in downloadable static copies and keep the per-page server requirement in the export findings.

- Add `jini-first check --all`, which scans every tracked file in an app and reports every overlap with a Jini capability, honouring `jini-first.allow.json`.

- Leave the error reference out of a message when no incident was recorded, instead of quoting the all-zero placeholder.

- Stop a restart, a credential metadata write and a webhook save when their run was cancelled while they were waiting.

- A static publish can turn off forms that no server will receive: pass the host's HTML editor as `formSourceEdits`.

- A static publish that turns off forms no longer also disables sign-in links. Downloads are unchanged.

- Say why a Vercel Blob share link is refused and what to use instead. A public Blob download cannot carry `Cache-Control: no-store` or `X-Robots-Tag: noindex`, so the link is still refused. `ArtifactStorePort` gains an optional `unverifiedMessage` that the share service shows in place of the generic verification refusal, and keeps when cleanup also fails. The Vercel plugin no longer suggests adding a Blob token for share links.

## 0.7.56

- Evaluate coverage diff thresholds using each test tier’s own branch totals and hits. V8 can report different branch totals when the tiers execute different code.

## 0.7.55

- Add a host check that reports fail-fast GitHub Actions workflows and release steps that can run after failed checks.

## 0.7.51

- The site backup tool descriptions no longer name a particular Git host in their search keywords.

- Verify each shared import buffer once and honor cancellation during verification before committing staged file changes.

- Include the total dropped reference count in static export reports and show when the report contains only a sample.

- Honor cancellation during post preview and archive verification without leaving partial archive changes.

## 0.7.50

- Report the total number of unique dropped references in static exports alongside the existing capped array.

- DNS mail requirements no longer keep the previous mail provider's records after a provider change. Records added from the mail provider are now marked when saved; requirements you supplied yourself are kept. Entries saved by an earlier version carry no mark and are not removed automatically.

- Offer server-side reuse of a saved publish credential when the host exposes it for a source control provider.

- The downloadable static copy now reports a sign-in link as needing a server when the site is published under a base path.

## 0.7.49

- Show the provider message and a warning for a partial static publish.

- A stored or typed name with an underscore, a capital or a dot (an email template field, a form answer key, a provider or plugin id) no longer crashes the screen that shows it. These names now pass through `agentHandleSegment` before becoming part of an agent handle. Names that were already valid keep the same handle.

- Show consent warnings in the results of static publishing and export while preserving the successful outcome.

- Keep the latest source-control credential label and provider when an update leaves those fields unchanged.

## 0.7.48

- Use the latest successful publish address for an origin when the publish history includes timestamps.

- Update HTML parsing and serialization to parse5 8.1.1.

- Render publishing history on browsers without URL.parse or Array.prototype.toSorted.

- Show host-supplied publishing history, including loading and error states, with accepted requests labeled separately from reachable sites.

- Saving a publish key again for another host it serves now updates the saved key instead of adding a second one, and a shared key seen through a read-only view no longer reports a failure after it has saved. Importing a site whose title ends in a period or space works. Switching deployment tabs asks before dropping an unsaved Dockerfile draft. The database copy card names each left-out reason with its own row count and shows the time zone. A form delivery whose shared connection is no longer permitted now says authorization is required and is not retried.

## 0.7.47

- A media file is no longer left half written when a write fails, for example on a full disk, and replacing a file can no longer destroy the old one. Backups skip the temporary files used while writing.

- The deployment overview now says "Not available yet" for the full-site option, in plain words, in every locale.

- A static publish now returns `formsWarning`, naming the forms and pages, when exported forms would have nothing to receive their submissions. The assistant result and `PublishRunResult` show it. Publishing is not blocked.

- `ShareExpiryControls` offers its dismiss button only for an expired link, and shows the expiry as a readable date and time. A new optional `locale` picks the language.

- Hosts without a "Soon" plugin lock no longer need to supply one. `findSoonAgentPlugin` and `soonCatalog` (site import) and `isError.notReady` (agent plugin set-enabled) are optional and deprecated. Hosts that pass them behave as before.

## 0.7.45

- Tool descriptions for `media_convert_video`, `publish_content_publish` and `source_control_execute_commit` no longer say the call waits for approval. The host decides that, so the text is now true with or without an approval card. `@jini-ai/core` documents what each `approval.confirmation` value means for hosts.

- Restore facts that tool descriptions had lost: which tools accept a chat attachmentRef, that a missing observation is not evidence of absence, the failed-commit result shape, and how permanent deletion from Trash works.

- A site update that was blocked or failed its live check now tells the owner the reason. Write the reason a readiness or verification port returns as text for the owner.

- A failed static publish writes one warning with the target, duration and outcome code.

- The share schema incident record keeps the redacted database error and its code.

## 0.7.44

- Route diagnostics through the shared logger so the log-safety ratchet passes. The `routine-wake-reconcile-failed` log entry now reports the error's class and code instead of its message; the `onError` callback still receives the original error.

- Refresh the published capability index for typed tool permission refusals and blocked publish messages.

- Index the centered admin tab recovery state and its page toolbar visibility signal.
- Index the shared browser stale-chunk recovery helpers for capability lookup.
- The Node static-export adapter gets `parse5` from DevOps dependencies. Hosts do not install the parser separately.

# @jini-ai/devops

## Unreleased

- Extend `./local-dev` with preview port leases for bounded real-bind retries and port release after shutdown.
- Add `./checks/package-lock` and `jini-check-package-lock` to gate npm lockfile publication against explicit registry origins and paths.

## 0.7.6

### Changes

- Harden site backup and export failure handling and trace import attempts.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add reusable deployment, static export, DNS, and approved site-update workflows with host-supplied ports.
- Forward publish cancellation, honor the selected credential, and correct missing srcset assets and bounded retention sweeps.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1

## 0.7.0

### Patch Changes

- 8fe045b: `@jini-ai/devops/deploy` exports the deploy contribution contracts: the parsers `parseDeployTargetsFile`, `parseDeployOpsFile` and `parseDeployConfigsFile`, the module validators `asDeployTargetModule`, `asDeployOpsModule` and `asDeployConfigGeneratorModule`, `isContainedDeployConfigPath`, and the descriptor, registry and module types for deploy targets, deploy ops and deploy config generators. The installed deploy-target ABI types carry a `Plugin` prefix (`PluginDeployTargetModule`, `PluginDeployHostKit`, ...) so they do not collide with the package's own port names.
- afbe5a2: Expose deployment tool orchestration through explicit host ports, preserving bounded I/O, secret custody, approval ordering and accepted-dispatch history.
- Updated dependencies [8fe045b]
- Updated dependencies [c393010]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0
  - @jini-ai/platform@0.7.0

## 0.6.22

- Static publish runs as a background job with progress (`deploy/publish-jobs`); a failed provider build is reported as failed and timeouts report what is known.

## 0.6.20

- `electron` is a classified opt-in peer (`jini.optionalPeers`): only `@jini-ai/devops/local-dev`'s `selectNodeRuntime` loads it. A host that packages a server importing `local-dev` (listen/retirement helpers) no longer fails its staged-closure audit on that dev-only runtime picker (the first host's desktop 0.1.27).

## 0.6.19

- Staged-closure audit: a nameless `package.json` (a dual build's `dist/cjs/package.json` = `{"type":"commonjs"}`) no longer hides the owning package's `jini.optionalPeers` opt-in, so a CommonJS entry's optional peer is classified the same as its ESM twin (`@jini-ai/sandbox/dist/cjs/e2b/provider.js` -> `@e2b/code-interpreter`).
- Import reader: a local `function require(...)` or `class require` declaration now shadows the module `require` in its scope, like a parameter or variable already did. `@jini-ai/db`'s kernel capability checks (`require("interactiveTransactions")`, `require("backup")`) no longer read as missing packages in the staged-closure audit (desktop release run 41494042238).
- Electron payload staging (`stageTransitiveDependencies`): a transitive package whose own nested dependency conflicts with the hoisted version now ships that version nested under itself, at npm's position, instead of failing with "Package version conflict while flattening <name>" (desktop release run 41398191741: nested debug 4 beside a top-level debug 2). Conflicts on the caller's own roots still refuse; the error now names the conflicting directory and its dependent.

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.13

### Patch Changes

- c31264d: Move `canonicalJson` to `@jini-ai/core/records` so packages below devops can reuse it (the infra outbox request digest). `@jini-ai/devops/dns` re-exports it unchanged.
- 31819c8: The Stripe `PaymentsProvider` adapter moved unchanged out of `@jini-ai/capability-providers` into the `payments-stripe` provider plugin (move only: commerce's payment contract is canonical, conversion is deferred, and no host selects or activates it). Removed: the `@jini-ai/capability-providers/adapters/stripe` subpath. The hardwiring check treats `provider-plugins/` sources as provider adapters.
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

- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11

## 0.6.10

### Patch Changes

- ea8d883: Preserve positional array-binding holes in hardwiring debt identities.
- e16a907: Stabilize hardwiring finding identities, reject parse errors, accept injected env defaults, and share installed-public-export inventory and debt adapters.
- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10

## 0.5.6 — 2026-10-22

- 2026-10-22: node:dns authoritative resolver (./dns/node), IPv6 canonicalization and RRset checks in DNS verification, coverage.

- `./dns` (new): generic DNS contract kernel, lots D1–D3. RRset record model (structured MX/CAA, TXT 255-byte chunking, ALIAS, proxy flags, provider alias targets); `DnsProvider` with `capabilities.automatic`; pure `planDnsChanges` (preserve-by-default, only conflicting address records change, SPF merge never adds a second `v=spf1`, blockers for CNAME coexistence, apex CNAME without flattening, CAA excluding the target CA, partial/unknown inventory = zero changes) + sha-256 `fingerprintPlan`; `checkDelegation` (NS); authoritative-nameserver `verifyRequirements` with propagated/pending/mismatch/unknown and 30s→10min backoff, 48h cap; approval binding to workspace + provider account + zone + expiry (deletes human-only, apex/MX/delete non-rememberable); built-in `manual` provider with copyable instructions and delegated-subzone lookup; `createDnsProviderRegistry` on the shared provider registry. Apply engine/journal, vendor extraction = later lots.

## 0.5.5 — 2026-10-16

- Static export crawls `<video poster>` images and reports what it dropped (0de2f161).

## 0.5.3 — 2026-10-08

- Desktop 0.1.13 release fixes: see commits a2659d24 (admin), 5695a7c3 (chat, agent-runtime), 8ad4ac5c (devops).

## 0.5.2

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.5.1).

## 0.5.1 — 2026-10-04

- `@jini-ai/devops/local-dev` exports `listenServer`.
- Internal `@jini-ai/*` dependencies are caret ranges (`workspace:^`) instead of exact pins, so a host on a newer patch resolves a single copy without an override.

## 0.5.0 — 2026-10-02

### BREAKING

- Published source-control, deployment, static-export and packaging targets use concept paths. Clock-only sleeping uses SleepPort and HTTP contracts use core; Node deployment guards are isolated in ./deploy/node.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## Unreleased

- BREAKING: reachability requires a paired `guard` and `fetch`. Move concrete URL/DNS/undici wiring and `lookupImpl` overrides to new `./deploy/node` default adapter `createNodeReachabilityPorts`; existing probe and polling budgets remain.

### Added

- `./source-control`: trusted provider catalog, provider kit, repository validation,
  preview and credentialed commit orchestration with isolated artifact cleanup.
- `./static-export` and `./static-export/node`: injected manifest/app/asset/export
  orchestration and explicit loopback, writer and theme-inventory Node adapters.
- `./packaging/electron` and `./packaging/electron/typescript`: dependency staging,
  archive byte verification, reachable-import and stability policies; host-bound
  archive/parser/packer adapters. TypeScript is an optional peer.
- `./agent-jobs`: bounded, resumable CLI jobs with host-supplied execution and
  filesystem ports, stream-based completion and retained raw logs.
- Package integration, object-fetch adapter and whole-source neutrality contracts.

### Fixed

- Compilation: published-type checks sort copies of readonly directory listings;
  deployment integration tests use the daemon executor's object arguments. The
  Node reachability adapter attaches its validating Agent at runtime without
  intersecting incompatible Node and undici dispatcher types.
- `./agent-jobs`: resume only from regular report files (following file symlinks).
  Final-artifact write/removal failures fail the affected job and leave the pool scheduling.
- `./packaging/electron`: native-magic inspection reads at most four bytes per file
  through a bounded `readPrefix` filesystem port. Custom npm staging adapters must
  supply this capability; no whole-file fallback is allowed. Other packaging adapters
  retain their existing shape. Node descriptor cleanup includes read failures.
- Regression tests cover resume, each final-artifact persistence failure, sparse/short
  prefix reads and missing-capability refusal. Verification deferred by owner directive.

### Breaking

- Source directories now name their capabilities: `source-control`, `static-export`,
  `deploy`, `packaging/electron` and `agent-jobs`. All package export keys are retained;
  only source/output targets move. Internal job-path imports are removed.
- `./packaging/electron`: rename the delay-only `ClockPort` type to `SleepPort`;
  its method and the `observeMovingPaths` argument shape remain unchanged.
- `./deploy`: rename the loose `JsonObject` type to `UnknownRecord`, retaining
  `Record<string, unknown>` rather than tightening provider metadata/config values.
- `./source-control`: adopt core/primitives' canonical `HttpClientPort` without a
  local declaration. `send({ request }, { redirect })` replaces `send(request)`;
  import `HttpRequest`/`HttpResponse` from core in place of the removed
  `SourceControlHttpRequest`/`SourceControlHttpResponse` declarations.

- `./deploy`: helpers, factories, `DeployError` construction and deploy/host/SigV4
  port methods now take required argument objects followed by optional argument
  objects. Publish metadata/response headers and registration options move to
  the second object. Reachability requires object-argument fetch; polling also
  requires object-argument clock/delay ports. Protected-response detectors take
  `{ resp, body }`. Export names are retained; no positional adapter is supplied.
- The newly extracted source-control and static-export fetch dependencies also
  take `({ url }, { init })`. Host-selected native fetch is bound through
  `createSourceControlFetchAdapter({ fetch })` or `createExportFetchAdapter({ fetch })`.

### Additional checks

- `./checks/published-types`: registry drift, published typecheck, linked-package checks,
  and captured-log diagnosis with explicit filesystem, runner, installer and project ports.
- `./local-dev`: environment-file loading and listener parsing/lookup with host-supplied paths and commands.
- `./checks/coverage`: LCOV parsing, contamination/baseline evaluation, aggregate and two-tier floors,
  disk-inventory gap ratchets, and runner/glob drift policies with caller-supplied roots and classifiers.
- `./checks/node`: optional Node filesystem/environment/process and npm executable adapters.
- Generalized regression suites and a consumer-reference guard. Verification deferred by owner directive.

## 0.4.0

### Breaking

- `./deploy`: the four hosting-vendor targets are removed, with their constants
  and helpers: `VercelDeployTarget`, `NetlifyDeployTarget`,
  `CloudflarePagesDeployTarget`, `GitHubPagesDeployTarget`, `*_TARGET_ID`,
  `CLOUDFLARE_PAGES_ASSET_*`, `isVercelProtectedResponse`,
  `chunkCloudflarePagesAssetUploads`, `cloudflarePagesAssetHash`,
  `listCloudflarePagesZones` and their config/metadata types. A host now
  supplies its own targets as `DeployTargetModule`s built on `DeployHostKit`.
- `deploy.publish`'s tool description no longer names any provider.

### Unchanged

- `DeployTarget`, `DeployTargetToken`, `publishDeploy`, `deploy.publish`
  (`createDeployPublishToolRegistration` and its policies), the host-kit types,
  and the naming, reachability and redirect-guard helpers.

### Added

- A guard test that fails if a hosting-vendor name appears anywhere under
  `packages/devops/src`.

## 0.3.3

### Added

- `./deploy`: `DeployPublishInput.responseHeaders` (`ResponseHeaderSet`), the header
  set a caller wants every published page served with; each target renders it
  into its own host format or ignores it.
- `./deploy`: the injection contract for host-supplied targets:
  `DeployTargetModule` (`create({ credential, config, kit })` returning a
  `DeployTarget`, plus optional `validateConfig`, `basePath`,
  `verifyCredential`) and `DeployHostKit` (timed `fetch`, timeouts, `sleep`,
  reachability, naming and redirect-guard helpers, a SigV4 client factory,
  `DeployError`), with their context and result types. Type-only; additive.

## Earlier

### Added

- `./deploy`: deploy targets for Vercel, Cloudflare Pages, Netlify, and GitHub
  Pages, plus typed DI composition, guarded `deploy.publish`, naming, and
  reachability checks.
