# Coverage exceptions — Jini, 2026-11-28 (integ/merge-30)

Only three EXCEPTION kinds are allowed: barrel / type-only files, other-OS paths, deterministic sort tie-breakers. REFACTOR = code that cannot run (listed, not tested; bug-fix run 2 deletes or reworks it). BUG = failing test written (see cloud-results/merge-30-MJ.md bug table).

path:line | kind | reason | proposed change (REFACTOR)
---|---|---|---
devops/src/deploy/site/tool-registrations.ts:106 | BUG | export input accepted arrays because isRecord includes them | FIXED use isNonArrayRecord before permission checks; regression table passes the empty array as an input value
admin widgets/react/hooks/use-widget-instance-editor.hooks.ts:66, menus/hooks/use-menu-editor.hooks.ts:217, pages/hooks/page-editor-recovery.hooks.ts:39 | BUG | useDirtyGuard gets translate: key => key, unsaved-changes prompt never localized (translations exist) | pass editor's t (open, owner)
cms/src/public-http/routes/publish-trust/handshake.ts:131 | BUG | Host without protocol built origin "://host" | FIXED 404625777 (empty origin, test first)
cms/src/widgets/site/__tests__/publish-content.test.ts:52 | BUG | TEST bug: as-never port fake lacks findByKey (93a34bfd4 UNTESTED); fails every run | complete the fake ports (open)
mcp/src/federation/hosted/store-input.ts:79,90 | BUG | too-long refusal always said "8192-character limit" regardless of host limit | FIXED 3c917b09d (uses ports.credential.limit)
admin/src/screens/media/rules.ts:264-265 | EXCEPTION | sort tie-breaker (unique ids) | 
agent-plugins/src/admin-surfaces/plugin-state.ts:117 | EXCEPTION | sort tie-breaker | row ids unique per plugin
chat react/features/{bridged-chat,conversation-chat-pane,conversations}/index.ts | EXCEPTION | barrel | 
cms/src/react/media/index.ts, cms/src/posts/sql/index.ts | EXCEPTION | barrel | 
db/src/transfer/schema-catalog.ts:246, db/src/site/repo.memory.ts:119 | EXCEPTION | sort tie-breakers | 
integrations/src/api-connections/hosted-mcp/index.ts:5-6, integrations/src/secrets/index.ts:1-2 | EXCEPTION | barrel | 
mcp/src/federation/hosted/store-ports.ts | EXCEPTION | type-only | 
platform/src/process.ts:358 | EXCEPTION | ?? process.platform default (host OS) | 
platform/src/retention/index.ts, db/src/events/index.ts, db/src/gated-mutations/index.ts, db/src/settings/index.ts, db/src/verified-origin/index.ts | EXCEPTION | barrel | 
plugins/src/host/tools/contract.ts:4-9 | EXCEPTION | type-only | 
user-management/src/members/repo.memory.ts:102, user-management/src/newsletter/repo.memory.ts:239 | EXCEPTION | sort tie-breaker | 
admin browser/server-reconnect.ts:61 | REFACTOR | next === status never | remove guard
admin browser/settings-events.ts:105 | REFACTOR | lastEventId always string | drop ??
admin consent/consent-i18n.ts:24 | REFACTOR | [locale] ?? {} dead | drop
admin content-analysis-i18n.ts:414, email-tabs-i18n.ts:201, core/i18n-common.ts:91,278, auth-i18n.ts:57, page-editor-i18n.ts:431-432 | REFACTOR | guards only fire on malformed constant dictionaries | fixed-length typed tuples
admin core/manifest/rules.ts:186 | REFACTOR | !panel throw impossible | buildAgentPageMap returns panel
admin pages/lib/page-preview-youtube.ts:17 | REFACTOR | src null impossible | getAttribute ?? ""
admin pages/lib/prettify-html.ts:159 | REFACTOR | match[1] ?? "" (mandatory group) | match[1]!
admin plugins/hooks/use-plugins.hooks.ts:175 | REFACTOR | settingsPluginId ?? "" | early return
admin routines/Routines.hooks.ts:70 | REFACTOR | post try/catch/finally unreachable | let ok
admin screens/routines/routines-api.ts:85 | REFACTOR | instanceof always true | drop
admin security/controllers/root-key-reveal.ts:40, shared-keys.controller.ts:37 | REFACTOR | V8 point after return in catch+finally | let ok; return ok after try
admin security/credential-forms.rules.ts:50 | REFACTOR | worksFor ?? [] dead | type guard
admin shell/hooks/use-conversation-deep-link.ts:37 | REFACTOR | ports.query non-null during lookup | capture in effect
admin shell/lib/addons-routes.ts:99 | REFACTOR | legacyDetailPath only with detail | pass detail
admin shell/lib/browser-stream.ts:142 | REFACTOR | requestLock checked at 233 | pass narrowed
admin shell/lib/descriptor-i18n.ts:26, shell/hooks/use-desktop-view-release.hooks.ts:12 | REFACTOR | split()[0] ?? x | destructuring default
admin sites/use-local-sites.hooks.ts:58 | REFACTOR | stopServing?.target ?? "" | pass target
admin skills/SkillInstallConfirmation.tsx:16, SkillRemoveConfirmDialog.tsx:10 | REFACTOR | always-true check / only mounted when removing | compute in branch / narrow prop
admin skills/skills-page-dictionary.ts:255, webmcp/webmcp-i18n.ts:68 | REFACTOR | fallback over fixed data | complete per-locale typing
admin storage/hooks/use-storage.hooks.ts:48 | REFACTOR | bytes ?? 0 after null check | type-guard filter
admin storage/storage-screen-bindings.tsx:36 | REFACTOR | default type="button" unused | drop
admin taxonomy/TaxonomyTermList.tsx:407, TermPicker.tsx:138,143,167, sites/AllSitesTab.tsx:219 | REFACTOR | missing-handle throws; lists built from same rows | index directly
admin taxonomy/hooks/use-term-detail-panel.hooks.ts:86, use-merge-term-section.hooks.ts:196 | REFACTOR | ref set same render, check always false | delete
admin widgets/react/components/WidgetInstanceNotices.tsx:37-38 | REFACTOR | default in exhaustive switch | drop
agent-plugins/src/connect/apply-connect-defaults.ts:76 | REFACTOR | .allow in !defaults?.allow redundant (planAgentPluginToolGrant returns null) | reduce to !defaults
agent-plugins/src/connect/credential-save-tool.ts:101 | REFACTOR | unreachable default (selectSave refuses other kinds) | never exhaustiveness check
agent-plugins/src/lifecycle/search-projection.ts:46-47 | REFACTOR | dead ?? fallbacks | narrow agentVisiblePluginCandidate return type, drop ??
agent-plugins/src/lifecycle/search.ts:127 | REFACTOR | description ?? '' (always set) | narrow return type
agent-plugins/src/site/memory-i18n.ts:174 | REFACTOR | ?? key after hasOwn | typed lookup
analytics/src/site/visitor-analytics.ts:26 | REFACTOR | requireVisitorEventTracker can't throw (provenance requires tracker) | resolve once, pass down
chat react/components/ToolCard.rules.ts:51 | REFACTOR | null/object check never fires | drop
chat store/runtime/attempt-base-retention.ts:98 | REFACTOR | row?.items ?? 0 | executeTakeFirstOrThrow
cli/src/run-command.ts:192-193 | REFACTOR | unreachable after structuredHttpFailure/exitWithStructuredError (never) | return it
cms admin-http/routes/change-sets/revert.ts:76 | REFACTOR | !authorize never fires | non-optional param
cms admin-http/routes/entries/create.ts:16 | REFACTOR | rawBody ?? {} unreachable | drop
cms admin-http/routes/media/byte-size.ts:33 | REFACTOR | sha256 undefined impossible | shared iterator / !
cms admin-http/routes/pages/delete.ts:36 | REFACTOR | rollback Promise.resolve() side unreachable | restore unconditionally
cms admin-http/routes/system/browser-telemetry.ts:72 | REFACTOR | split()[0] ?? "" | regex replace
cms members/complete-sign-in.ts:77, unlink-identity.ts:64 | REFACTOR | headers ?? {} never falls back | required headers type
cms publish/content/apply-retire.ts:108 | REFACTOR | validateRetire guarantees handler.retire | return narrowed handler
cms publish/content/file-tree-policy.ts:510, publish/transfer/file-blob-index.ts:95 | REFACTOR | impossible undefined | non-null
cms publish/trust/revocations.ts:194, provisioning-status.ts:36 | REFACTOR | default: undefined as never in exhaustive switch | delete default
cms redirects/redirects.ts:637 | REFACTOR | status always "active" | literal
cms site-inspection/site-profile.ts:553 | REFACTOR | JSON.stringify(JsonValue) ?? "" | drop ??
cms themes/preview/refresh.node.ts:24, publish/trust/grant.ts:308 | REFACTOR | split()[0] ?? "" | drop ??
cms trash/site/adapters/redirect.ts:53, taxonomy/sql/entry-term-repo.ts:131, term-repo.ts:178, trash/sql/table-adapter.rows.ts:23 | REFACTOR | count query ?? 0 | non-optional
cms widgets/caption-track.ts:52-54 | REFACTOR | new URL with fixed base never throws | drop try/catch
cms workspace/repo.memory.ts:55-56 | REFACTOR | assertVersionedWrite always throws at 0 rows | throw directly
cms/src/comments/site/provider-selection.ts:52 | REFACTOR | non-function proxy members never read | bound method only
cms/src/forms/email-sender-fields.ts:44 | REFACTOR | final return undefined for file refs (filtered earlier) | fold into ternary
cms/src/forms/repo.memory.ts:100-104, cms/src/seo/write-service.ts:283-286,351-353,358-360 | REFACTOR | line after await assertVersionedWrite({changedRows:0}) (always throws) | throw/return it or never-typed helper
cms/src/media/site-import/bindings.ts:63 | REFACTOR | refusals.logEgressRefusal closure dead | Omit type
cms/src/media/site/library-save-attachment.ts:29 | REFACTOR | createdBy always set | narrow return
cms/src/media/video-transcode.ts:53, media/replace-media-file.ts:115 | REFACTOR | contentType never undefined | take string, drop ??
cms/src/pages/html-inverse.ts:33 | REFACTOR | isJsonObject(row.bodyJson) false side unreachable: PostRecord.bodyJson is typed JsonObject (test with off-type values removed from 849620df7-era gap test) | drop the guard or widen the row type at the storage boundary
cms/src/public-http/http/shared/post.ts:71 | REFACTOR | showAuthor already defaulted | narrow type
cms/src/public-http/http/site/form-validation-i18n.ts:43, public-http/middleware/theme-static-assets.ts:63 | REFACTOR | split()[0] ?? x | !
cms/src/public-http/middleware/theme-preview-refresh.ts:48 | REFACTOR | oldest.done impossible | drop guard
cms/src/publish/content/backstop-service.ts:167 | REFACTOR | !rows | 
cms/src/publish/content/sql/raw-row-sqlite.ts:85 | REFACTOR | value undefined impossible after column check | values[name]!
cms/src/settings/site/publish-content.ts:166 | REFACTOR | label undefined after hasOwn | return label
cms/src/widgets/duplicate-embeds.ts:59,75, cms/src/widgets/html/media-html.ts:64,73,145 | REFACTOR | impossible undefined guards / style children always text | for-of / pop loop / narrow
cookie-consent/src/site/pre-consent-cache.ts:23 | REFACTOR | capture group always matches | match[1]!
core/src/contracts/server/request-body.ts:63, diagnostics/src/browser-diagnostics.ts:31 | REFACTOR | split(';')[0] ?? '' | regex replace
core/src/errors/catalog.ts:192 | REFACTOR | : {} unreachable after filter | type-guard filter
core/src/text/format-timestamp.ts:43 | REFACTOR | en-US formatter parts always present | typed map
daemon agent-executor/argv-prompt-variants.ts:146-147, acp-events.ts:307-308, pi-rpc-events.ts:214-215 | REFACTOR | code after await failBeforeSpawn() (Promise<never>) | return failBeforeSpawn(...)
daemon http/attachment-routes.ts:35, http/attachments.ts:359 | REFACTOR | post try/catch unreachable | single return
daemon http/db-ops.ts:239-243, http/delegated-tools.ts:353-357, byok-meta-tool-result.ts:122-125, tool-result-media.ts:143-147, agent-executor/child-stream-events.ts:50-54 | REFACTOR | default of exhaustive switch | TS exhaustiveness
daemon http/frontend-guest-scope.ts:24 | REFACTOR | JSON.parse catch unreachable (only mint signs) | drop or inject key
daemon http/runs.ts:342 | REFACTOR | params.runId ?? '' | drop
daemon http/sse-commit.ts:20 | REFACTOR | placeholder resolveResponse never called | withResolvers
db owner-store/index.ts:24 | REFACTOR | countAll always 1 row | executeTakeFirstOrThrow
db site/tool-registrations.ts:284 | REFACTOR | optionalNumber reader unused | Pick InputReaders
db sqlite/compaction-steps.ts:75,77 | REFACTOR | integrity_check always 1 row | non-null destructure
db sqlite/db-ops.ts:146-147 | REFACTOR | for(;;) exit unreachable | recurse from catch
desktop-host/src/tauri/tauri-sidecar.ts:27 | REFACTOR | early return unobservable (exit settled) | delete
devops/src/backup/site/backup-service.credentials.ts:73 | REFACTOR | label===undefined throw after length===1 | destructure + combined check
devops/src/backup/site/bundled-export-file-policy.ts:48 | REFACTOR | get right after set | cache in branch
devops/src/backup/site/share-preparation-steps.ts:112 | REFACTOR | same pattern | const [skipped]=...; if (skipped) throw
devops/src/backup/site/static-export-selection.ts:82 | REFACTOR | names map always has themeId | keep loop-order results
devops/src/checks/coverage/lcov.ts:54 | REFACTOR | parts.at(-1) ?? '' — split always ≥1 part | slice after lastIndexOf('/')
devops/src/checks/env-access.ts:105 | REFACTOR | binding element w/o propertyName always Identifier | read element.name.text
devops/src/deploy/react/StaticCredentialSteps.tsx:241 | REFACTOR | picker only rendered when saved set | required prop
devops/src/deploy/site/deploy-targets/registry.ts:151 | REFACTOR | claimants[0] at length 1 | destructure
devops/src/packaging/electron/update-manifest-merge.ts:69 | REFACTOR | repeats empty check of line 66 | keep one
devops/src/static-export/html-url-locations.ts:45 | REFACTOR | parse5 always gives style child location | drop : []
devops/src/static-export/transforms.ts:198 | REFACTOR | startsWith('/') always true (line 195) | decoded.slice(1)
diagnostics/src/redaction/secret-scan.ts:18,23 | REFACTOR | guards for g-flag/empty patterns over fixed list | inject patterns or drop
diagnostics/src/web-evidence/page-performance-script.ts:49 | REFACTOR | after for(;;) unreachable | condition in loop header
diagnostics/src/web-screenshot/tool-registrations.ts:49 | REFACTOR | ctx.signal required by type | pass { signal }
http-kit/src/deferred-body.ts:24 | REFACTOR | ?? {} dead (error always truthy) | drop
infra/src/events/outbox/worker.ts:354, ui/src/features/mcp-ui/surfaces/fields.ts:81-83 | REFACTOR | exhaustive never default runtime throw | drop runtime throw
mcp/src/client/css-url-refs.ts:49 | REFACTOR | redundant end > first guard | const close = closeOfRef(text, end)
mcp/src/federation/hosted/probe.ts:136 | REFACTOR | post try/catch unreachable | result var
mcp/src/federation/hosted/store-credentials.ts:177 | REFACTOR | clientSecret === "" impossible | delete
mcp/src/federation/hosted/store-input.ts:96,169 | REFACTOR | parsed object always object; err always Error | drop guard / (err as Error).message
mcp/src/server/loopback-fetch.ts:26,27,29 | REFACTOR | dead ?? on Node response fields | drop fallbacks
platform asset-cache.ts:246 | REFACTOR | guessed always truthy | one table for ext/mime
platform download-lock.ts:81 | REFACTOR | lock==null impossible | type AcquiredLock
platform fetch-with-timeout.ts:228,282,288 | REFACTOR | unreachable post-try code; never-called no-op abort; signal.aborted false after throwIfAborted | restructure / withResolvers / delete
platform mail/email-template.ts:88,131; db transfer/copy-order.ts:113 | REFACTOR | ?? "" after own-key check; pop/shift undefined in length-checked loop | read once / for-pop loop
platform mail/purpose-gate-probe.ts:22 | REFACTOR | isReady closure dead | call validateMode directly
platform mail/test-send.ts:154,181 | REFACTOR | redirected only when redirectTo defined; oldest.done impossible | return redirectTo with outcome / drop guard
platform process-top-footprint.ts:9 | REFACTOR | multiplier undefined impossible (regex) | const record type
platform retention/preview-store.ts:11 | REFACTOR | expired sweep unobservable | add size()
protocol/src/a2ui/common-types.ts:83 | REFACTOR | failed zod parse always has an issue | issues[0]!.message
sidecar/src/json-ipc.ts:109 | REFACTOR | code == null arm dead | typeof code === 'string' ? code : null
sidecar/src/supervision/child-readiness.ts:59,110 | REFACTOR | !finish / timer after settle impossible | call finish unconditionally
ui/src/features/charts/catalog-manifests.ts:28 | REFACTOR | load closure never called | shared rejecting loader
user-management/src/newsletter/send-pipeline.ts:529 | REFACTOR | deferred always sets retryAfterMs | make required
packages/admin/src/react/testing-kit.tsx:144,155-156,162,293,381-382 | REFACTOR | Required test-kit keyboard, cache-reset and chat lifecycle slots are intentionally inert; no state or I/O outcome exists for their empty bodies | Make inert capabilities explicit in the public AdminKit contract before removing its required callback slots
packages/admin/src/screens/settings/SettingsUiTabs.tsx:48 | REFACTOR | The inert Memory panel requires action callbacks but has no memory store or enabled interaction | Add a read-only variant to the public MemorySettingsPanel props so these callbacks can be omitted
packages/agent-runtime/src/model-catalog-live-discovery.ts:94 | REFACTOR | Every live cache read supplies credential-scoped discovery; the public cache constructor still requires an unused default callback | Add a cache mode requiring per-read discovery before removing the constructor callback
packages/agent-plugins/src/connect/federate-mcp.ts:458 | REFACTOR | The built-in static-token projection requires sealedOAuth, already returned above; custom host projections are part of the public port | Define the sealed-token invariant on the host projection contract before deleting this compatibility operand
packages/cms/src/media/site/import-media-entity.ts:316 | REFACTOR | The concrete write-once resolver throws only MediaSourceImmutableError for plain media records; the alternate preserves unexpected-error propagation | Use a typed resolver outcome before removing the public import failure propagation path
packages/cms/src/media/site/publish-content.ts:286-287 | REFACTOR | Restore never calls clock or outwardErrorMessage, but both callbacks are required by the public ImportMediaEntityDeps type | Narrow restoreImportedMedia to its actual restore dependency contract, then omit these callbacks
packages/cms/src/navigation/site/publish-content.ts:71 | REFACTOR | The concrete menu validator throws Error subclasses for transferred JSON trees; the non-Error arm preserves the public diagnostics contract | Give the validator a typed failure result before narrowing the contributor error formatter
packages/cms/src/admin-http/routes/system/site-imports.ts:311 | REFACTOR | The list spec refuses only an absent principal, already excluded by the authenticated host gate | Introduce an authenticated principal type at the public request adapter before removing the alternate reply
packages/cms/src/public-http/routes/plugin-contributions.ts:103 | REFACTOR | Admin auth middleware supplies principal before dispatch; its optional lookup preserves the public host-adapter shape | Type authenticated admin dispatch separately from public and member dispatch before dropping the optional lookup
packages/cms/src/media/site/provider-credential-store.ts:101 | EXCEPTION | Deterministic sort equality requires duplicate vault identities; workspace snapshots guarantee unique identities |
packages/cms/src/entries/repo.trash-aware.memory.ts:219 | EXCEPTION | Deterministic id tie-break equality requires duplicate records with the same repository id |
packages/cms/src/posts/sql/search-index.ts:86-88,118,181,206 | BUG | Zero or invalid batch sizes could stall indexing indefinitely | FIXED positive safe-integer validation before storage access in backfill and reindex; bounded regression tests authored, not run

core/src/contracts/runtime.ts:1-9 | EXCEPTION | Pure re-export barrel; runtime behavior belongs to the exported modules. |
desktop-host/src/app-version/index.ts:1-2 | EXCEPTION | Pure re-export barrel. |
desktop-host/src/electron/selftest/index.ts:2 | EXCEPTION | Pure re-export barrel. |
core/src/args-convention.typecheck.ts:1-103 | REFACTOR | Compile-time rejection fixture intentionally contains invalid runtime calls and a declaration-only app. | Move negative examples to a declaration-only type-test fixture without changing accepted APIs.
core/src/contracts/server/route-table.ts:96 | EXCEPTION | Deterministic specificity sort tie-breaker; registration rejects identical matching route shapes. |
daemon/src/routines/routine-store.ts:205 | EXCEPTION | Deterministic run-ID sort tie-breaker; recordRun refuses duplicate IDs. |
devops/src/backup/site/import-index/backfill.ts:70 | EXCEPTION | Deterministic import-ID sort tie-breaker; scanned record filenames identify unique imports. |
devops/src/backup/site/import-backend.ts:293 | EXCEPTION | Deterministic import-ID sort tie-breaker; registry IDs are unique. |
platform/src/fs/reviewed-file.ts:41 | EXCEPTION | Other-OS paths: Windows lacks O_NOFOLLOW, O_NONBLOCK and O_NOCTTY; retain native flag fallbacks. |
platform/src/retention/measure-tree.ts:73 | EXCEPTION | Other-OS paths: Windows lacks O_DIRECTORY and O_NOFOLLOW; identity checks remain active. |
plugins/src/host/node/discovery.ts:186 | EXCEPTION | Other-OS path: O_NONBLOCK availability differs by host OS. |
user-management/src/identity/tool-registrations.ts:145-146 | EXCEPTION | Deterministic reference-ID sort tie-breaker; each reference row has a unique ID. |
vibecoding/src/node/store.ts:128 | EXCEPTION | Deterministic code-unit sort tie-breaker for unique manifest Map keys. |
core/src/approval-batch-chain.ts:94 | REFACTOR | Direct-batch describe always returns ask=false; the required approval transport callback cannot run. | Introduce a direct-plan variant of ApprovalSteps so callers can omit askHuman without changing public approval behavior.
core/src/approval.ts:198,293 | REFACTOR | Direct plans never ask; dialog requests always supply decide, so placeholder execution is never selected. | Split direct and decision-only proposal contracts before removing their required callback fields.
vibecoding/src/node/project.ts:157,164-166 | REFACTOR | Private revision history never calls listParts, validate, snapshot or restore on its pointer; the shared EditTarget contract requires these callbacks. | Narrow the public history-target contract before removing unused pointer operations; constant-ID and initialized-state guards were removed in this lane.
mcp/src/agent-install/install.ts:328 | BUG | OpenCode folded command arrays were compared by identity after JSON parsing. | FIXED command values compare with isDeepStrictEqual; existing folded-command regression test retained, execution deferred.

devops/src/backup/site/share-preparation.ts:80 | REFACTOR | The real captureProjectedDatabase never returns savedKeys, but the public ShareSteps return contract still advertises the retired saved-key capability. | Remove the retired savedKeys result/options across the public share-step contracts before deleting its buffering, projection and notice callbacks.
devops/src/source-control/site/provider-kit.ts:40 | REFACTOR | The object-ABI HTTP send adapter is discarded: the returned site facade exposes the original positional httpClient. | Split createKit transport and policy contracts so this facade can request policy helpers without constructing an unused send closure.
diagnostics/src/web-evidence/playwright-page-capture.ts:340 | REFACTOR | renderPage owns contexts and never closes a borrowed browser; the browser port still requires an unused close callback. | Narrow renderPage to a borrowed-browser contract and remove only this wrapper; keep lease.release cleanup.
http-kit/src/dev-proxy.ts:158 | REFACTOR | Native parsed requests always have a URL, but the exported handler accepts the broader IncomingMessage type. | Introduce a parsed-request boundary contract before removing its missing-url compatibility fallback.
http-kit/src/node-bridge.ts:125,180,468 | REFACTOR | Native parsed requests supply URL/method; the exported bridge accepts broader IncomingMessage inputs that retain those defaults. | Narrow the public host input contract before removing missing URL/method defaults; mandatory regex/split fallbacks were removed in this lane.
integrations/src/custom-credentials/credentialed-request.ts:73 | REFACTOR | Request and verification use resolver.resolve; target description constructs a separate adapter, so this resolver.describe closure has no caller. | Split the public CredentialedRequestDeps resolver contract into describe and resolve capabilities before removing the unused closure.
packages/devops/src/backup/site/share-zip.ts:97 | REFACTOR | addBackupEntry's sole caller always supplies a bundled-file policy from the caller or the required host default, so the optional call's absent-policy branch cannot run. | Require bundledFilePolicy in the private helper's options and call it directly; retain both caller-supplied and host-default policies.
chat/src/store/runtime/durable-run-store.ts:84-120 | BUG | Accepted queued-input receipt text was redacted in the user row but persisted unmasked in the recovery request. | FIXED mask receipt text before serializing accepted_json while retaining the browser envelope; regression assertions retained and strengthened, not run.
chat/src/react/features/chat-pane/hooks/useChatPane.hooks.ts:783-805 | BUG | A start rejected before React rendered the composer clear could mistake sent text or files for a newer draft and lose the refused input. | FIXED synchronize the composer snapshot refs when taking the draft; immediate-refusal regression verifies text, files and folders, not run.
packages/chat/src/store/__tests__/types.fixture.ts:6-8,11,19-26,28-29 | EXCEPTION | Type-contract fixture for store assignability and required database tables; its emitted factory examples and fakes are compiler inputs, already checked by types.test.ts, not runtime behavior. |
packages/core/src/__tests__/admin-agent-plugin-row.typecheck.ts:5,8 | EXCEPTION | Type-contract fixture proving DTO key inclusion and host maturity narrowing; reading its emitted constants cannot verify either compiler constraint. |
packages/core/src/__tests__/admin-module-contract.typecheck.ts:2,8,10-18,20-24 | EXCEPTION | Type-contract fixture proving core-token compatibility and ports inferred across pages; emitted example values only witness assignability. |
packages/core/src/contracts/agents/__tests__/agents-contract.typecheck.ts:3,6-10,13-15,18-21,24,27 | EXCEPTION | Type-contract fixture for agent definitions, environment assignability and transport-independent queries; example callbacks and values are compiler scaffolding. |
packages/core/src/contracts/site/__tests__/credential-sets.typecheck.ts:5,7,11 | EXCEPTION | Type-contract fixture proving summaries omit sealed data and project credentials satisfy the declared port; emitted witnesses do not implement credential handling. |
packages/core/src/contracts/site/__tests__/page-html-store.typecheck.ts:3-8,10-12,15,18-19 | EXCEPTION | Type-contract fixture proving workspace scoping and the required capturedVersion method; local no-op stores witness types rather than implement persistence. |
packages/core/src/settings/__tests__/principal-lookup.typecheck.ts:5-7,9-10 | EXCEPTION | Negative type-contract fixture proving a raw repository cannot satisfy the active-principal policy port; executing its dummy lookup cannot check assignability. |
http-kit/src/__tests__/core-server-contract.typecheck.ts:5-6,8-12,19-21 | EXCEPTION | type-only contract fixture; imports and assignments pin structural assignability at compile time and have no runtime consumer | Keep compiler validation; do not import placeholder objects into runtime tests.
platform/src/__tests__/core-contracts.typecheck.ts:6-7 | EXCEPTION | type-only contract fixture; conditional-type assignments pin the platform union and blob contract at compile time | Keep compiler validation; runtime assertions on literal true cannot detect type drift.
daemon/src/ports/__tests__/fakes/runtime.ts:13 (release, releaseSync) | REFACTOR | Fake lock passes an obsolete release callback bag through an as-never cast; neither callback exists on the HeldFileLock contract received by callers | Replace the obsolete callbacks with the current HeldFileLock lockPath/assertHeld contract; remove release/releaseSync rather than testing off-contract calls.
packages/daemon/src/host/__tests__/fixture.ts:35 | REFACTOR | Function axis: the placeholder release callback is replaced synchronously by the Promise constructor before gate returns, so callers cannot execute its throw. | Replace the placeholder with a definitely assigned resolver and document synchronous Promise initialization.
packages/db/src/transfer/destination-store.ts:99-110 | REFACTOR | Branch axis: loop exhaustion cannot run because a successful patch returns, a missing or replaced destination returns, and the third failed patch always throws. | Replace the bounded for condition with an explicit attempt loop whose existing third-failure guard remains the exit limit.
ui/src/features/charts/catalog-manifests.ts:24-26 | REFACTOR | The private catalog registry is used only to list and select provider descriptors; no caller can invoke its rejecting loader. | Replace the required executable loader with a descriptor-only registry contract; this gives the existing line-28 exception its current source coordinates.
chat/src/core/assistant-client/ag-ui-live-turn.ts:133 | REFACTOR | The stopping-only armIdle branch cannot run: segment admission and byte delivery reject stopping turns, and reentrant card clearing finishes settlement before arming idle. | Remove the redundant state.stopping operand while retaining the reachable settled guard.
chat/src/core/assistant-client/ag-ui-live-turn.ts:140 | REFACTOR | Only a live confirmation observation calls park, after active-segment and session-liveness checks; missing or stopped state cannot reach its guard. | Remove the redundant guard and narrow the active segment at the confirmation boundary.
chat/src/core/assistant-client/ag-ui-live-turn.ts:156,313,366 | REFACTOR | Promise executors synchronously replace the abort and acceptance placeholders, and construction replaces onAbort before any signal can call it. | Use definite assignment or withResolvers and construct the abort callback without an executable placeholder.
chat/src/core/assistant-client/ag-ui-live-turn.ts:227 | REFACTOR | receiveText admits only TEXT_MESSAGE_CONTENT, whose shared translator emits only text events or an empty list. | Narrow the text translator result and remove the impossible non-text continue.
chat/src/core/assistant-client/ag-ui-live-turn.ts:176-190 | BUG | Stop could win after the response observer saw an un-aborted signal but before the promise race handed the response to its reader, leaving the body uncancelled. | FIXED retain response ownership with an abort listener through the request handoff; deterministic regression cases added, execution deferred by owner.
daemon/src/http/__tests__/characterization/harness.ts:112 | REFACTOR | The catalog routes probe only catalogFor and unscoped; the unscoped proxy's Reflect.has fallback has no caller. | Replace the proxy with an explicitly typed unscoped catalog dependency bag.
daemon/src/http/__tests__/characterization/harness.ts:199,205-213 | REFACTOR | Every mount now uses mountList and ignores the supplied Express registration proxy, so its get trap, layer formatter and recording branches never run. | Delete the retired recordingApp proxy and layerName helper and stop passing app to list-only mounts.
devops/src/deploy/site/publish-tool-credential.ts:290-291 | REFACTOR | After cancelled, expired and abandoned runs return, the secret-card union contains only saved, blank and failed; the final outcome fallback cannot run. | Make the remaining status switch exhaustive and delete the unreachable fallback.
devops/src/backup/site/share-preparation.ts:82,92 | REFACTOR | The real captureProjectedDatabase never returns savedKeys, so its encrypted-key result fields and notice spread cannot run; the existing line-80 exception covers the same retired capability. | Remove savedKeys from the public ShareSteps contract and then delete its remaining result and notice branches.

db/src/site/tool-registrations.ts:281-282 | REFACTOR | The database read-tool factory consumes no inputRecord or string reader; these optional callbacks are constructed but never called. | Omit the unused readers from this host binding; retain the readers used by database transfer tools.
daemon/src/host/tool-gaps.ts:50-52 | REFACTOR | The private collector always supplies JSON.stringify of a complete ToolGapEntry, so absent detail and a rejected decode cannot occur at this sink. | Narrow the collector sink to typed ToolGapEntry delivery before removing the decode compatibility guard.
devops/src/deploy/site/publish-credentials/store.ts:62 | REFACTOR | validateConnection rejects a missing token before either caller builds hintTokenOf, so the absent-token return cannot run. | Make the helper accept a required validated token and remove its empty-object arm.
devops/src/deploy/site/publish-credentials/store.ts:317 | REFACTOR | Both saveConnection callers always supply provider, so the undefined-provider operand cannot occur in currentPublishLabelConflict. | Require provider in the private save input before removing its undefined guard.
chat/src/core/assistant-client/ag-ui-approval-relay.ts:216 | REFACTOR | A first answer enters resumeParked synchronously while its exchange is live; stopping or settling removes that exchange, and repeated answers return the latched promise. | Remove the redundant entry guard after encoding the live-exchange invariant on the private submission path.
daemon/src/routines/scheduler.ts:87 | REFACTOR | Branches: the private default logger receives only diagnostic strings or a plain holderId object; undefined JSON results and serialization failure cannot occur through its callers. | Narrow the private detail contract to string or holderId metadata and remove the unused stringify fallback and catch.
daemon/src/routines/scheduler.ts:476 | REFACTOR | Branch: fireSlot calls admitRoutine only after checking createdByKind is agent, so the non-agent return cannot run. | Remove the duplicate provenance guard while retaining the agent admission check at fireSlot.
plugins/src/host/node/runtime-core.ts:101 | REFACTOR | Branch: a nonempty separator-free plugin ID accepted by SAFE_PLUGIN_ID_SEGMENT cannot resolve to the install root itself; the filesystem-root prefix refusal is tested. | Remove the impossible liveDir equality operand while retaining the path containment refusal.
plugins/src/host/node/runtime-core.ts:106-108 | REFACTOR | Lines and branches: the parked root always ends in -trash and a validated nonempty plugin ID is exactly one child segment, so neither parked containment refusal can run. | Remove the redundant parked-path guard after the shared plugin-ID validation.
chat/src/core/assistant-client/ag-ui-transport.ts:555 | REFACTOR | Branches: the closed-over runClient always supplies isAcceptedAgUiRun; neither optional-call nor nullish fallback can select the absent-method path. | Make the internal client contract require isAcceptedAgUiRun and call it directly, preserving the public optional interface.
chat/src/core/assistant-client/ag-ui-transport.ts:564 | REFACTOR | Branches: the approval relay sets stopped before forwarding a cancellation terminal and suppresses later callbacks, so aborted input signals cannot be the first true stop predicate. | Rely on the relay-owned stopped flag for this private guard after documenting its cancellation ordering.
platform/src/net/__tests__/fixtures/local-probe-tls.ts:70 | REFACTOR | The 128–255-byte DER length arm cannot run: fixed P-256 signatures encode below 128 bytes and every fixed certificate envelope exceeds 255 bytes. | Extract the general DER encoder into a separately testable utility with boundary-sized inputs; keep the fixture templates and their certificate claims unchanged.
cms/src/publish/content/tool-registrations.ts:414 | REFACTOR | A dense repository result with length 1 has a first row; no await or mutation occurs between the length check and access. | Destructure and narrow the sole saved destination after the length check, removing the impossible undefined guard.
devops/src/backup/site/sources.ts:279,490 | REFACTOR | lstat cannot report both directory and symbolic link; the true isSymbolicLink arm is masked by the preceding non-directory refusal. | Keep the non-directory refusal and remove the redundant symbolic-link operand after the lstat invariant is explicit on the filesystem port.
devops/src/backup/site/sources.ts:634,732 | REFACTOR | Native fs/promises unlink and realpath I/O rejections for the typed string paths are Error objects carrying code; non-Error and missing-code arms cannot originate at these closed boundaries. | Move native filesystem error classification behind a typed adapter; retain existing missing-path handling and unexpected-error logging.
db/src/sqlite/compaction-steps.ts:48 | REFACTOR | SQLite integrity_check returns at least one row on success and corruption, so an absent first result cannot occur on a real connection. | Narrow the pragma result to a non-empty tuple and destructure it as verifyRewrite already does; preserve failed integrity checks and close-on-error behavior.
daemon/src/routines/durable-scheduler.ts:107 | REFACTOR | The non-owner return cannot run: reconcile checks ownership before ensureLease, and every onTimer caller checks the same ownership synchronously before entering it. | Remove the duplicate private ownership guard; retain the caller fences and expired-lease renewal checks.
chat/src/core/assistant-client/ag-ui-confirmation-session.ts:104 | REFACTOR | The stale non-cancellation submit return cannot run: answer checks the live pending card and invokes the first-answer latch synchronously; cancellation bypasses this guard. | Remove this duplicate entry guard while retaining answer validation and the checks after asynchronous resume delivery.
chat/src/core/assistant-client/ag-ui-confirmation-session.ts:185 | REFACTOR | The initial empty onAbort callback is replaced synchronously before any listener is registered, so it is never invoked. | Construct the state and abort handler without an executable placeholder, preserving listener identity for cleanup.
cms/src/react/widgets/WidgetConfigFields/WidgetConfigFields.tsx:413-414 | REFACTOR | The default return has no member in the closed WidgetTypeKey union: the seven supported types are all handled above it. | Replace the dead fallback with a compile-time exhaustiveness check without inventing an unsupported widget type in tests.
vibecoding/src/node/project.ts:108 | REFACTOR | Every validation try/catch path returns or throws; the finally block runs, but its synthetic normal-continuation branch has no caller-visible outcome. | Compute the validation result inside try/catch, release listeners and timer in finally, then return after finally.

packages/platform/src/web/tool-registrations.ts:42 | REFACTOR | ToolExecutionContext requires an AbortSignal, so the missing-signal alternative cannot run through a valid tool call. | Pass { signal: ctx.signal } unconditionally after narrowing any legacy host adapters to the required context contract.
chat/src/store/__tests__/transactions-contract.ts:34 | REFACTOR | The test takes the run lock after a terminal transaction that always writes settled=1, so its settled=0 draft-write arm cannot run under the controlled ordering. | Replace the test-owned conditional write with an explicit settled-state assertion and test any production late-save policy through its own public seam.
cms/src/react/media/hooks/use-grid-pages.hooks.ts:113 | REFACTOR | MediaGridPage requires counts and hasUntypedActive, so the nullish defaults after the shown-page guard cannot run for a valid page. | Remove the two redundant defaults or explicitly validate legacy wire pages before this typed hook.
cms/src/react/media/hooks/use-grid-pages.hooks.ts:131 | REFACTOR | The exact-item query is enabled only with a non-null itemId; its fetch callback cannot select the empty-ID fallback through the real query hook. | Capture a narrowed item ID in the enabled fetch path before removing the redundant fallback; keep the disabled query key stable.
diagnostics/src/web-evidence/playwright-page-capture.ts:175,351 | REFACTOR | Implicit fallthrough after these try/catch/finally blocks cannot run: success returns a capture and every caught failure throws; listener and lease cleanup are exercised on both outcomes. | Restructure to one explicit outcome after cleanup if the coverage mapper still records a fallthrough branch; preserve cancellation and borrowed-browser ownership.
packages/cms/src/pages/html-document-store.ts:331 | REFACTOR | Revision lookup shares the write transaction with the matched page row; a missing row contradicts that invariant, although the public lookup port still returns an optional row. | Introduce a transaction-scoped required-row lookup contract before removing the defensive no-op.
packages/devops/src/backup/site/tool-registrations.ts:160 | REFACTOR | The private create action never receives format; static export dispatches through its separate static action. | Remove format from the private ShareAction input and the unused create-action spread.
packages/devops/src/deploy/site/publish-tool-execution.ts:304 | REFACTOR | A running snapshot comes from PublishJobStore.latest, whose snapshot contract requires jobId; only the idle fallback omits it. | Preserve the running snapshot's discriminated type and remove the missing-job-ID guard.
packages/cms/src/publish/content/raw-file-contributor.ts:125 | REFACTOR | selectedPaths rejects an absent file reader before selectedFile runs; the captured env.files reference is readonly. | Pass the admitted file reader to the pack steps and remove the redundant missing-reader throw.
packages/cms/src/publish/content/raw-file-contributor.ts:145 | REFACTOR | selectedPaths requires the readonly backstop.fileBlobIndex before packFile runs. | Carry the admitted index through the pack environment and remove the redundant missing-index throw and optional lookup.
packages/cms/src/publish/content/raw-file-contributor.ts:177 | REFACTOR | selectedFile always supplies a nonempty reason for a missing file, so the missing-file operand and nullish reason fallback cannot select a new outcome. | Return a success-or-refusal union from selectedFile and remove the redundant missing-file checks and fallback.
packages/cms/src/publish/content/raw-file-contributor.ts:258 | REFACTOR | Only the missing-files operand is unreachable: checkRawFile already returns a blocking reason when files is absent; the other missing gateway ports are tested. | Narrow the admitted file-reader type and remove only the redundant files operand, retaining changeSets, outbox and authorize checks.
cms/src/publish/content/raw-row-contributor.ts:131 | REFACTOR | The private row reader is reached only through packRawRows, which returns before packing when its fixed row port is absent. | Require RawRowPort in readSelectedRow and packSelectedRow and remove the redundant missing-reader throw.
cms/src/publish/content/raw-row-contributor.ts:157 | REFACTOR | A packing handler with a row port was built from a present backstop; only the missing-backstop optional arm is unreachable, while missing selection and missing rows are tested. | Capture the present backstop with its row port in a narrowed environment; retain the optional selection and rows fallbacks.
cms/src/publish/content/raw-row-contributor.ts:217 | REFACTOR | A missing row port already returns a blocked reason from precheckRawRow, so apply cannot reach the missing-port arm of the command-gateway guard. | Narrow the row port after precheck and remove only the redundant port check; retain all three command-gateway checks.
cms/src/publish/content/raw-row-contributor.ts:248,255 | REFACTOR | This handler's concrete precheck returns only string or null; the shared handler interface alone introduces the object-refusal alternatives. | Call precheckRawRow directly in undo or preserve its concrete return type, then remove the two object-refusal alternatives.
admin/src/shell/components/AssistantDock/hooks/assistant-transport.hooks.ts:203,209 (reported catch branch 206) | REFACTOR | The private binding helper always receives the AbortSignal.any result from its sole caller, so its missing-signal optional arms cannot run. | Require signal in pageBindToken and use direct signal operations; keep cancellation and late-binding-failure handling.
admin/src/browser/server-reconnect.ts:61 | REFACTOR | The shared poll is published before notifying listeners; its status sequence always changes online/unreachable to reconnecting, then reconnecting to online/unreachable, and markReachable calls only from unreachable. The same-status guard cannot fire. | Remove the redundant same-status guard while retaining the shared-promise publication and markReachable guard.
devops/src/deploy/ops-secrets.ts:97-98 | REFACTOR | readSecret returns only {value:string} or {absent:true}; comparisonOfRead receives only that required result, so absent cannot be false and the final undefined fallback cannot run. | Narrow comparisonOfRead to DeployOpsSecretRead and return absent after the value arm; keep readComparison's real no-reader and thrown-read fallbacks.
packages/admin/src/pages/lib/page-preview-youtube.ts:6 | REFACTOR | Branch: iframe[src] selects only elements with a src attribute; the synchronous getAttribute read cannot return null. | Remove the redundant nullish fallback after the attribute-presence selector, keeping empty src values rejected by URL parsing.
packages/cms/src/forms/attachment-cleanup.ts:65 | REFACTOR | Branch: the private captured-key helper is called only after storageKeys.length is truthy; no supported cleanup path supplies an absent key list. | Pass the checked captured keys as a required helper argument and remove its unreachable empty-list fallback.
packages/chat/src/core/ag-ui/resume.ts:134 | REFACTOR | Branch: a live pause slot is taken synchronously after its address check, with no intervening callback that could remove it; the undefined return arm cannot run. | Give the already-live claim operation a guaranteed-take contract and return the claimed entry directly.

packages/devops/src/static-export/site/public-origin-policy.ts:26 | REFACTOR | The true arm repeats configured-origin loopback validation: resolveConfiguredOrigin has already rejected every host matched by isRenderHost. | Return parsed.origin after configured-origin acceptance; retain isRenderHost for rewriting render URLs.
packages/cms/src/publish/content/apply-report.ts:373 | REFACTOR | openRun seeds effectiveRowsByKey for every report row before applying or verifying; no code removes those entries, so the optional lookup and row.outcome fallback cannot run. | Read the seeded outcome directly with an invariant comment.
packages/diagnostics/src/observability/tracker.ts:100 | REFACTOR | Normal fall-through at finally is unreachable: the try always returns and the catch always throws; existing tests exercise cleanup for both successful work and synchronous/asynchronous failure. | Restructure the return around cleanup without changing failure identity or the exactly-once lifecycle.end contract.
devops/src/backup/site/static-download-html.ts:49 | REFACTOR | backendFormTarget rejects nodes without sourceCodeLocation before formEdits is called, so the missing-location throw cannot run for a stable parsed node. | Pass a source-located element to formEdits and remove its redundant missing-location guard.
agent-plugins/src/lifecycle/mail/selection.ts:41 | REFACTOR | Cleanup returns on success and rethrows on the third conflict or any non-conflict, so the bounded loop cannot fall through. | Express the terminal attempt outside the retry loop without changing the three-attempt limit.
admin/src/screens/media/rules.ts:276-278 | EXCEPTION | Deterministic ID sort tie-breaker equality requires duplicate media IDs; library rows have unique IDs. The older 264-265 row refers to this helper before it moved. | Retain equality for comparator completeness.
chat/src/core/ag-ui/event-reduction.ts:114 | REFACTOR | The private reduced helper receives only tool_use and tool_result payloads, and translateRunAgentPayload always returns an event for both; its empty-array arm cannot run. | Narrow the private payload type to these two variants and remove the impossible null fallback.
devops/src/static-export/html-url-locations.ts:65 | REFACTOR | Every script visited here comes from parse5 with sourceCodeLocationInfo enabled, which supplies its authored start-tag location; parse5 never synthesizes script elements. | Narrow the parser-owned script location before removing the missing-source/start-tag guard; retain the reachable missing end-tag fallback for EOF scripts.
agent-plugins/src/site/automatic-agent-plugins.ts:106 | REFACTOR | The choice try returns an answer and its catch always rethrows; the completion point after finally has no normal fall-through path. Existing ownership tests cover success and refusal cleanup. | Capture the answer before returning after the pending-state cleanup, preserving rejection and consent behavior.
agent-plugins/src/site/automatic-agent-plugins.ts:251-252 | REFACTOR | Both tool-preparation try and catch return; the finally completion has no fall-through result. The existing preparation-failure test exercises warning and retry. | Store the preparation result and return after finally, preserving warning, empty fallback and detached-entry release.
chat/src/react/features/chat-pane/hooks/useChatPane.hooks.ts:578-579,814,824,1165 | REFACTOR | The concrete useComposer always returns its folders array; these missing-composer-folders fallbacks cannot run. Accepted inputs may omit folders and their separate fallbacks remain reachable and tested. | Make folders required in UseComposerResult, then remove only the concrete-composer nullish fallbacks; retain input.folders fallbacks. Measured lines 809,819,1160 moved to 814,824,1165.
packages/cms/src/posts/repo.memory.ts:259 | REFACTOR | Branch: normal fall-through into finally cannot run because the try returns and the catch rethrows; commit and rollback both invalidate real shared evidence in repo.memory.test.ts. | Restructure transaction settlement to return or rethrow after one shared invalidation step, preserving rollback and original error identity.
packages/provider-plugins/src/observability-sentry/sentry.ts:98 | REFACTOR | Branch: project ?? '' cannot take its fallback because pathname.split('/') always has at least one string before pop(), including an empty pathname. | Assert the nonempty split invariant on project and remove only its nullish fallback; keep every invalid-DSN refusal.
packages/agent-plugins/src/lifecycle/tools/capabilities.ts:260 | REFACTOR | Branch: normal fall-through into finally cannot run because the try returns and the catch throws the sanitized error; return and throw both retire real capabilities in capabilities.characterization.unit.test.ts. | Move the return or sanitized throw after a single session-retirement step while preserving cleanup on sanitizer failure and original error propagation.
