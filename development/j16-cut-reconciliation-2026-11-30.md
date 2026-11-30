# J16 — pinned Jini cut reconciliation, 2026-11-30

Status: **PARTIAL**. Completed slice: audit all 32 pinned cuts, reconcile their overlap with all 111 merge-30 rows, and separate the remaining work by package ownership. This is source review, not fresh coverage or cloud certification.

Reviewed tree: `708dcff67` (the dispatch's base). Inputs:

- Tovu `development/coverage-ledger-2026-11-28.md`, J-R01–J-R32, pinned originally to Jini `d1ced6c5be45`.
- Jini [coverage-exceptions.md](coverage-exceptions.md), lines 22–132 at the reviewed tree. These are 111 **rows**, several naming multiple branches or files.

The historical rows remain unchanged; a pointer to this audit is appended to Jini's exception list. `Ex-J:NNN` below refers to the original source line, not a newly measured uncovered line. Source anchors below refer to this checkout. No tests, builds, installs, typechecks, or git mutations ran.

## Result and dispatch boundaries

| Area | Pinned rows | Already present in source | Retained / needs witness work | Merge-30 rows |
|---|---:|---:|---:|---:|
| Runtime/UI (plugins, agent-runtime, ui, server; other non-CMS runtime packages in merge-30) | J-R01–J-R08 (8) | 8 | 0 | 81 |
| Identity/integrations (user-management, integrations, including their React surfaces) | J-R09–J-R24 (16) | 14 | 2 | 1 |
| CMS | J-R25–J-R32 (8) | 8 | 0 | 29 |
| Total | 32 | 30 | 2 | 111 |

Only one direct duplicate is confirmed between the two lists: **J-R12 = Ex-J:132** (required deferred retry delay in `newsletter/send-pipeline.ts`). Other rows sharing an area are not automatically aliases. Do not add 32 and 111 as a count of live cuts.

There is **no newly approved production deletion** in this slice. Existing source already implements 30 pinned proposals; J-R15's adoption guard has a reachable dependency-binding counterexample; J-R19 requires the reserved test-witness rewrite. The remaining 106 `NEXT` merge-30 rows still need current caller, port, export and witness proof. Their classification below is routing, not cut approval.

## Pinned source audit

`PRESENT` means the proposed production form already exists at the reviewed base. It does not claim a green cloud run or endorse historic test deletions. In particular, J-R02's previous witness changes still belong in Opus's review sample.

| ID | Disposition | Current evidence (`packages/` prefix) |
|---|---|---|
| J-R01 | PRESENT | `plugins/src/host/node/runtime-boot.ts:48` supplies only `onEnabled`; `runtime-reload.ts:46` builds only enable callbacks and `:58` passes `enabled: true`. Actual boot quarantine disable handling remains at `runtime-boot.ts:34`. |
| J-R02 | PRESENT; previous witness edits need Opus review | `agent-runtime/src/agent-protocol/acp/session-results.ts:21` has auth, explicit-model rejection and normal RPC failure routing without default-model recovery; `:153` admits only non-default requested models. `session-run.ts:461` builds effects without recovery. Retired recovery helper is absent from `models.ts`. `__tests__/session.handlers.unit.test.ts:73` retains auth precedence and `:87` explicit rejection witnesses. |
| J-R03 | PRESENT | `agent-runtime/src/providers/connection-test.ts:288` builds only the narrowed protocol union; its switch at `:290` has no default. The public unsupported-protocol refusal remains at `:401`. |
| J-R04 | PRESENT | `ui/src/react/components/CustomSelectMarkup.tsx` is absent. Active `ui/src/react/components/CustomSelect.tsx:1` remains. No new file deletion is needed. |
| J-R05 | PRESENT | `ui/src/features/tab-strip/scrollable.ts:57` uses `tabs[next]!` after target/index/key admission, retaining preventDefault, focus and click. |
| J-R06 | PRESENT | The current function is named `snippetForClient`, at `ui/src/features/integrations/rules.ts:178`: it calls `methodLabelForClient` before its exhaustive switch and has no trailing throw. The invalid-ID refusal remains in `methodLabelForClient` at `:121`. |
| J-R07 | PRESENT | `ui/src/features/mcp-ui/credential-card.ts:20` guarantees builder `details`; `:45` spreads that array directly and preserves the incoming form's optional-details fallback. |
| J-R08 | PRESENT | `server/src/kernel-base.ts:208` definite-assigns `disposeTracing`; `:228` assigns it before successful return. Acquisition cleanup remains at `:230`. |
| J-R09 | PRESENT | `user-management/src/members/repo.sessions.ts:114` uses the captured non-null session ID inside the outer conditional SQL exclusion. |
| J-R10 | PRESENT | `user-management/src/members/repo.memory.ts:206` reads the dense existing slot with `!`; stale-version, Trash and revocation-cutoff checks remain at `:207`. |
| J-R11 | PRESENT | `user-management/src/member-login/oidc-login.ts:157` uses `parts[1]!` after the two-part check and still rejects malformed domains. |
| J-R12 | PRESENT; duplicate of Ex-J:132 | `user-management/src/newsletter/send-pipeline.ts:284` requires `retryAfterMs` on deferred results, `:317` retains the provider-hint default, and `:532` forwards the required delay directly. |
| J-R13 | PRESENT | `user-management/src/react/mail/Email.tsx:49` accepts a nonempty readonly tuple and falls back to `parts[0]`. |
| J-R14 | PRESENT | `user-management/src/project-keys/attached-vault.ts:68` returns the sole row directly after handling explicit defaults and zero/multiple rows. |
| J-R15 | RETAIN adoption guard; do not dispatch the row as written | `user-management/src/project-keys/service.ts:125` captures `required.siteKeys`; `:141` passes the original dependency bag to the private helper, which separately destructures `siteKeys` at `:41`. The classifier at `:142` therefore does not prove the helper's port exists at `:50`. See the witness below. The lookup at `:152` does use the classifier's own capture; it can be considered separately after splitting this row. |
| J-R16 | PRESENT | `user-management/src/mail/status/provider-tool-registrations.ts:69` has create-only prefill with no rotate arm or action destructuring. |
| J-R17 | PRESENT | `user-management/src/admin-http/routes/users/access-shared.ts:74` uses the concrete parser's Error message while preserving the validation response. |
| J-R18 | PRESENT | `user-management/src/newsletter/delivery/tool-registrations.ts:165` directly describes the failure inside the existing post-launch catch. |
| J-R19 | OPUS-WITNESS; retained | `user-management/src/newsletter/tool-registrations.write.ts:80` still wraps the concrete describer in a second try/catch. `newsletter/__tests__/tool-registrations.write.diagnostic-failure.test.ts:11` replaces the module and `:30` requires the replacement to throw. Rewrite that witness with the real non-throwing describer and an uninspectable error before changing this source. |
| J-R20 | PRESENT | `integrations/src/credentialed-http/tools/tool-registrations.ts:413` has no private submission `scope`; `:523` saves without a scope spread. The downstream store's supported scope contract is outside this cut. |
| J-R21 | PRESENT | `integrations/src/custom-credentials/provider-settings-card.ts:72` and `:77` use admitted `field.options!`; `:104` still selects the choice path only for nonempty options. |
| J-R22 | PRESENT | `integrations/src/web-screenshot/web-screenshot.ts:258` uses `relPaths[index]!` in the synchronous tile projection. |
| J-R23 | PRESENT | `integrations/src/web-screenshot/web-screenshot.ts:312` definite-assigns only `onAbort`; `cancelTimer` keeps its initializer and finally removes the listener. |
| J-R24 | PRESENT | `integrations/src/webhooks/sql/webhook-repo.ts:364` and `:394` retain outer claim predicates and use the captured attempt number directly inside each SQL fence. |
| J-R25 | PRESENT | `cms/src/media/cover-image.ts:128` and `:247` pop from the private nonempty traversal/copy stacks with `!`. |
| J-R26 | PRESENT | `cms/src/pages/authoring-html.ts:9` directly pops from its nonempty scan stack, retaining bare-token and child checks. |
| J-R27 | PRESENT | `cms/src/html/site/source-edits.ts:14` directly pops from its nonempty parse stack, retaining child/template traversal. |
| J-R28 | PRESENT | `cms/src/forms/site/form-file-storage.ts:37` uses the last split member directly; name generation and principal resolution remain. |
| J-R29 | PRESENT | `cms/src/media/site-import/tool-registrations.ts:239` asserts the final path-split member while preserving the explicit-title path. |
| J-R30 | PRESENT | `cms/src/media/site/view-video-tool.ts:69` asserts the sole admitted source key; `:194` retains the image-preparer lookup check and `:199` derives frame time from that checked image. |
| J-R31 | PRESENT | `cms/src/forms/site/publish-content.ts:86` creates without a notify spread, while `:83` and `:85` preserve destination recipients on update. |
| J-R32 | PRESENT | `cms/src/media/site/bootstrap.ts:83` reads the guaranteed public transform directly after the fixed three find-or-create operations. |

## J-R15 preservation witness

Added `packages/user-management/src/project-keys/__tests__/service.behaviour.test.ts:103`, **a separately captured missing site-key source refuses adoption before attaching**.

The typed dependency bag has an optional `siteKeys` getter that returns a real injected source, then deletes its own optional property. The factory's classifier captures the source; the adoption helper receives an absent optional port. Permission lookup still uses the first capture, but adoption must refuse before its transaction or attachment runs. This uses no module replacement, off-type value, or non-null assertion in the fixture. The dependency interface permits removal of the optional property.

This is a preservation witness, expected to pass with the existing guard. It would fail the ledger's proposed two-guard deletion: the adoption path would reject with an accidental undefined-property error instead of its explicit refusal. It is **not** a claimed red-before-fix product test; production behavior is unchanged. Static test-declaration count for this file changes **12 → 13**; runtime totals remain unmeasured.

## Merge-30 crosswalk

All 111 original rows are listed once below, with their historical path spelling retained so the input can be checked without interpreting shorthand. These rows are not 111 unique functions. Revalidation of one file never automatically authorizes every path grouped into the same row.

- `NEXT-RUNTIME` / `NEXT-CMS`: source proof and applicable witness review remain; no deletion authorized by this audit.
- `HOLD J-O…`: conflicts with an explicit held contract in the older ledger; preserve it until that contract is reconciled.
- `PRESENT / J-O05 review`: the requested shared rejecting loader already exists at `packages/ui/src/features/charts/catalog-manifests.ts:24`, used at `:33`. The older registry/metadata concern must still be reconciled before claiming it resolved; do not delete the published loader requirement.
- `DUPLICATE J-R12`: already present, shown in the pinned source audit.

| Original row | Historical path(s) | Area / disposition |
|---|---|---|
| Ex-J:22 | `admin browser/server-reconnect.ts:61` | NEXT-RUNTIME |
| Ex-J:23 | `admin browser/settings-events.ts:105` | NEXT-RUNTIME |
| Ex-J:24 | `admin consent/consent-i18n.ts:24` | NEXT-RUNTIME |
| Ex-J:25 | `admin content-analysis-i18n.ts:414, email-tabs-i18n.ts:201, core/i18n-common.ts:91,278, auth-i18n.ts:57, page-editor-i18n.ts:431-432` | NEXT-RUNTIME |
| Ex-J:26 | `admin core/manifest/rules.ts:186` | NEXT-RUNTIME |
| Ex-J:27 | `admin pages/lib/page-preview-youtube.ts:17` | NEXT-RUNTIME |
| Ex-J:28 | `admin pages/lib/prettify-html.ts:159` | NEXT-RUNTIME |
| Ex-J:29 | `admin plugins/hooks/use-plugins.hooks.ts:175` | NEXT-RUNTIME |
| Ex-J:30 | `admin routines/Routines.hooks.ts:70` | NEXT-RUNTIME |
| Ex-J:31 | `admin screens/routines/routines-api.ts:85` | NEXT-RUNTIME |
| Ex-J:32 | `admin security/controllers/root-key-reveal.ts:40, shared-keys.controller.ts:37` | NEXT-RUNTIME |
| Ex-J:33 | `admin security/credential-forms.rules.ts:50` | NEXT-RUNTIME |
| Ex-J:34 | `admin shell/hooks/use-conversation-deep-link.ts:37` | NEXT-RUNTIME |
| Ex-J:35 | `admin shell/lib/addons-routes.ts:99` | NEXT-RUNTIME |
| Ex-J:36 | `admin shell/lib/browser-stream.ts:142` | NEXT-RUNTIME |
| Ex-J:37 | `admin shell/lib/descriptor-i18n.ts:26, shell/hooks/use-desktop-view-release.hooks.ts:12` | NEXT-RUNTIME |
| Ex-J:38 | `admin sites/use-local-sites.hooks.ts:58` | NEXT-RUNTIME |
| Ex-J:39 | `admin skills/SkillInstallConfirmation.tsx:16, SkillRemoveConfirmDialog.tsx:10` | NEXT-RUNTIME |
| Ex-J:40 | `admin skills/skills-page-dictionary.ts:255, webmcp/webmcp-i18n.ts:68` | NEXT-RUNTIME |
| Ex-J:41 | `admin storage/hooks/use-storage.hooks.ts:48` | NEXT-RUNTIME |
| Ex-J:42 | `admin storage/storage-screen-bindings.tsx:36` | NEXT-RUNTIME |
| Ex-J:43 | `admin taxonomy/TaxonomyTermList.tsx:407, TermPicker.tsx:138,143,167, sites/AllSitesTab.tsx:219` | NEXT-RUNTIME |
| Ex-J:44 | `admin taxonomy/hooks/use-term-detail-panel.hooks.ts:86, use-merge-term-section.hooks.ts:196` | Runtime/UI — HOLD J-O17 |
| Ex-J:45 | `admin widgets/react/components/WidgetInstanceNotices.tsx:37-38` | NEXT-RUNTIME |
| Ex-J:46 | `agent-plugins/src/connect/apply-connect-defaults.ts:76` | NEXT-RUNTIME |
| Ex-J:47 | `agent-plugins/src/connect/credential-save-tool.ts:101` | NEXT-RUNTIME |
| Ex-J:48 | `agent-plugins/src/lifecycle/search-projection.ts:46-47` | NEXT-RUNTIME |
| Ex-J:49 | `agent-plugins/src/lifecycle/search.ts:127` | NEXT-RUNTIME |
| Ex-J:50 | `agent-plugins/src/site/memory-i18n.ts:174` | NEXT-RUNTIME |
| Ex-J:51 | `analytics/src/site/visitor-analytics.ts:26` | NEXT-RUNTIME |
| Ex-J:52 | `chat react/components/ToolCard.rules.ts:51` | NEXT-RUNTIME |
| Ex-J:53 | `chat store/runtime/attempt-base-retention.ts:98` | NEXT-RUNTIME |
| Ex-J:54 | `cli/src/run-command.ts:192-193` | NEXT-RUNTIME |
| Ex-J:55 | `cms admin-http/routes/change-sets/revert.ts:76` | NEXT-CMS |
| Ex-J:56 | `cms admin-http/routes/entries/create.ts:16` | NEXT-CMS |
| Ex-J:57 | `cms admin-http/routes/media/byte-size.ts:33` | NEXT-CMS |
| Ex-J:58 | `cms admin-http/routes/pages/delete.ts:36` | NEXT-CMS |
| Ex-J:59 | `cms admin-http/routes/system/browser-telemetry.ts:72` | NEXT-CMS |
| Ex-J:60 | `cms members/complete-sign-in.ts:77, unlink-identity.ts:64` | NEXT-CMS |
| Ex-J:61 | `cms publish/content/apply-retire.ts:108` | NEXT-CMS |
| Ex-J:62 | `cms publish/content/file-tree-policy.ts:510, publish/transfer/file-blob-index.ts:95` | NEXT-CMS |
| Ex-J:63 | `cms publish/trust/revocations.ts:194, provisioning-status.ts:36` | NEXT-CMS |
| Ex-J:64 | `cms redirects/redirects.ts:637` | NEXT-CMS |
| Ex-J:65 | `cms site-inspection/site-profile.ts:553` | NEXT-CMS |
| Ex-J:66 | `cms themes/preview/refresh.node.ts:24, publish/trust/grant.ts:308` | NEXT-CMS |
| Ex-J:67 | `cms trash/site/adapters/redirect.ts:53, taxonomy/sql/entry-term-repo.ts:131, term-repo.ts:178, trash/sql/table-adapter.rows.ts:23` | NEXT-CMS |
| Ex-J:68 | `cms widgets/caption-track.ts:52-54` | NEXT-CMS |
| Ex-J:69 | `cms workspace/repo.memory.ts:55-56` | NEXT-CMS |
| Ex-J:70 | `cms/src/comments/site/provider-selection.ts:52` | NEXT-CMS |
| Ex-J:71 | `cms/src/forms/email-sender-fields.ts:44` | NEXT-CMS |
| Ex-J:72 | `cms/src/forms/repo.memory.ts:100-104, cms/src/seo/write-service.ts:283-286,351-353,358-360` | NEXT-CMS |
| Ex-J:73 | `cms/src/media/site-import/bindings.ts:63` | CMS — HOLD J-O24 |
| Ex-J:74 | `cms/src/media/site/library-save-attachment.ts:29` | NEXT-CMS |
| Ex-J:75 | `cms/src/media/video-transcode.ts:53, media/replace-media-file.ts:115` | CMS — HOLD J-O18 / J-O19 (split this row) |
| Ex-J:76 | `cms/src/pages/html-inverse.ts:33` | NEXT-CMS |
| Ex-J:77 | `cms/src/public-http/http/shared/post.ts:71` | NEXT-CMS |
| Ex-J:78 | `cms/src/public-http/http/site/form-validation-i18n.ts:43, public-http/middleware/theme-static-assets.ts:63` | NEXT-CMS |
| Ex-J:79 | `cms/src/public-http/middleware/theme-preview-refresh.ts:48` | NEXT-CMS |
| Ex-J:80 | `cms/src/publish/content/backstop-service.ts:167` | NEXT-CMS |
| Ex-J:81 | `cms/src/publish/content/sql/raw-row-sqlite.ts:85` | NEXT-CMS |
| Ex-J:82 | `cms/src/settings/site/publish-content.ts:166` | NEXT-CMS |
| Ex-J:83 | `cms/src/widgets/duplicate-embeds.ts:59,75, cms/src/widgets/html/media-html.ts:64,73,145` | NEXT-CMS |
| Ex-J:84 | `cookie-consent/src/site/pre-consent-cache.ts:23` | NEXT-RUNTIME |
| Ex-J:85 | `core/src/contracts/server/request-body.ts:63, diagnostics/src/browser-diagnostics.ts:31` | NEXT-RUNTIME |
| Ex-J:86 | `core/src/errors/catalog.ts:192` | NEXT-RUNTIME |
| Ex-J:87 | `core/src/text/format-timestamp.ts:43` | NEXT-RUNTIME |
| Ex-J:88 | `daemon agent-executor/argv-prompt-variants.ts:146-147, acp-events.ts:307-308, pi-rpc-events.ts:214-215` | NEXT-RUNTIME |
| Ex-J:89 | `daemon http/attachment-routes.ts:35, http/attachments.ts:359` | NEXT-RUNTIME |
| Ex-J:90 | `daemon http/db-ops.ts:239-243, http/delegated-tools.ts:353-357, byok-meta-tool-result.ts:122-125, tool-result-media.ts:143-147, agent-executor/child-stream-events.ts:50-54` | NEXT-RUNTIME |
| Ex-J:91 | `daemon http/frontend-guest-scope.ts:24` | NEXT-RUNTIME |
| Ex-J:92 | `daemon http/runs.ts:342` | NEXT-RUNTIME |
| Ex-J:93 | `daemon http/sse-commit.ts:20` | NEXT-RUNTIME |
| Ex-J:94 | `db owner-store/index.ts:24` | NEXT-RUNTIME |
| Ex-J:95 | `db site/tool-registrations.ts:284` | NEXT-RUNTIME |
| Ex-J:96 | `db sqlite/compaction-steps.ts:75,77` | NEXT-RUNTIME |
| Ex-J:97 | `db sqlite/db-ops.ts:146-147` | NEXT-RUNTIME |
| Ex-J:98 | `desktop-host/src/tauri/tauri-sidecar.ts:27` | NEXT-RUNTIME |
| Ex-J:99 | `devops/src/backup/site/backup-service.credentials.ts:73` | NEXT-RUNTIME |
| Ex-J:100 | `devops/src/backup/site/bundled-export-file-policy.ts:48` | NEXT-RUNTIME |
| Ex-J:101 | `devops/src/backup/site/share-preparation-steps.ts:112` | NEXT-RUNTIME |
| Ex-J:102 | `devops/src/backup/site/static-export-selection.ts:82` | NEXT-RUNTIME |
| Ex-J:103 | `devops/src/checks/coverage/lcov.ts:54` | NEXT-RUNTIME |
| Ex-J:104 | `devops/src/checks/env-access.ts:105` | NEXT-RUNTIME |
| Ex-J:105 | `devops/src/deploy/react/StaticCredentialSteps.tsx:241` | NEXT-RUNTIME |
| Ex-J:106 | `devops/src/deploy/site/deploy-targets/registry.ts:151` | NEXT-RUNTIME |
| Ex-J:107 | `devops/src/packaging/electron/update-manifest-merge.ts:69` | NEXT-RUNTIME |
| Ex-J:108 | `devops/src/static-export/html-url-locations.ts:45` | NEXT-RUNTIME |
| Ex-J:109 | `devops/src/static-export/transforms.ts:198` | NEXT-RUNTIME |
| Ex-J:110 | `diagnostics/src/redaction/secret-scan.ts:18,23` | NEXT-RUNTIME |
| Ex-J:111 | `diagnostics/src/web-evidence/page-performance-script.ts:49` | NEXT-RUNTIME |
| Ex-J:112 | `diagnostics/src/web-screenshot/tool-registrations.ts:49` | NEXT-RUNTIME |
| Ex-J:113 | `http-kit/src/deferred-body.ts:24` | NEXT-RUNTIME |
| Ex-J:114 | `infra/src/events/outbox/worker.ts:354, ui/src/features/mcp-ui/surfaces/fields.ts:81-83` | NEXT-RUNTIME |
| Ex-J:115 | `mcp/src/client/css-url-refs.ts:49` | NEXT-RUNTIME |
| Ex-J:116 | `mcp/src/federation/hosted/probe.ts:136` | NEXT-RUNTIME |
| Ex-J:117 | `mcp/src/federation/hosted/store-credentials.ts:177` | NEXT-RUNTIME |
| Ex-J:118 | `mcp/src/federation/hosted/store-input.ts:96,169` | NEXT-RUNTIME |
| Ex-J:119 | `mcp/src/server/loopback-fetch.ts:26,27,29` | NEXT-RUNTIME |
| Ex-J:120 | `platform asset-cache.ts:246` | NEXT-RUNTIME |
| Ex-J:121 | `platform download-lock.ts:81` | NEXT-RUNTIME |
| Ex-J:122 | `platform fetch-with-timeout.ts:228,282,288` | NEXT-RUNTIME |
| Ex-J:123 | `platform mail/email-template.ts:88,131; db transfer/copy-order.ts:113` | NEXT-RUNTIME |
| Ex-J:124 | `platform mail/purpose-gate-probe.ts:22` | NEXT-RUNTIME |
| Ex-J:125 | `platform mail/test-send.ts:154,181` | NEXT-RUNTIME |
| Ex-J:126 | `platform process-top-footprint.ts:9` | NEXT-RUNTIME |
| Ex-J:127 | `platform retention/preview-store.ts:11` | NEXT-RUNTIME |
| Ex-J:128 | `protocol/src/a2ui/common-types.ts:83` | NEXT-RUNTIME |
| Ex-J:129 | `sidecar/src/json-ipc.ts:109` | NEXT-RUNTIME |
| Ex-J:130 | `sidecar/src/supervision/child-readiness.ts:59,110` | NEXT-RUNTIME |
| Ex-J:131 | `ui/src/features/charts/catalog-manifests.ts:28` | Runtime/UI — PRESENT / J-O05 review |
| Ex-J:132 | `user-management/src/newsletter/send-pipeline.ts:529` | Identity/integrations — DUPLICATE J-R12 |

Crosswalk accounting: **106 NEXT** (79 runtime/UI + 27 CMS), **3 HOLD** rows (Ex-J:44, :73, :75), **1 PRESENT with contract review** (:131), **1 DUPLICATE** (:132) = **111**. No other merge-30 row was source-certified as applied or safe to delete in this slice.

The three conflict rows need special care:

- **Ex-J:44 / J-O17:** render-time ref writes do not by themselves prove an effect-time reset redundant. Keep scheduling defenses until a real effect-order witness or a narrower contract exists.
- **Ex-J:73 / J-O24:** an overridden egress logger does not prove the base refusal object is unused by every registrar/storage binding. Trace each injected shape first.
- **Ex-J:75 / J-O18–19:** the published transcode boundary and the internal byte-sniff fallback are separate cuts. Preserve tolerated runtime input and byte-based upload limits while proving each independently.

These conflict notes reconcile the supplied ledgers, not fresh reproductions of the associated code. Ex-J:131 is already in the proposed source form; the older owner-held architectural concern is not automatically resolved by that fact.

## Follow-up dispatches

1. **NEXT SLICE — identity/integrations:** Opus rewrites J-R19's mocked-describer witness, preserving exact acknowledgement and redaction assertions, then Codex can remove the redundant catch. Opus also reviews the already-landed J-R02 witness changes. Do not replace either task with a module-mocked coverage witness.
2. **NEXT SLICE — J-R15:** split lookup and adoption. The lookup guard uses one local capture and can be re-proven independently. Retain adoption refusal unless a separate change establishes a single shared port capture; preserve permission checks and adoption-before-attachment order. The new preservation witness must be reviewed if that capture contract changes.
3. **NEXT SLICE — runtime/UI:** revalidate the 79 `NEXT-RUNTIME` rows against current callers, exports, injected ports and existing tests. Start with simple private invariants; keep Ex-J:44 separate and resolve the Ex-J:131 registry concern before counting either closed. An old REFACTOR label alone is insufficient.
4. **NEXT SLICE — CMS:** revalidate the 27 `NEXT-CMS` rows against current storage and publish boundaries. Keep Ex-J:73 and :75 held as above. Split multi-file rows before dispatch if only some arms are proven.
5. **VERIFY IN CLOUD:** run the new witness and the existing project-key behavior suite with the package's Vitest runner; record actual test totals and failures. Remeasure coverage after approved source cuts. No coverage improvement is claimed here.

**NEEDS TOVU CHANGE —** update Tovu's coverage ledger after review: 30 pinned Jini rows are already present; J-R15's two-guard proof is invalid for adoption; J-R19 still needs its witness rewrite; Ex-J:132 aliases J-R12. This job does not edit Tovu.

**OWNER DECISION —** none required to land this audit and preservation test. Existing held contracts remain held; the audit does not resolve them by assumption.

## Round 2 — identity witness and lookup cuts

Base: `4e21f912d` (`codex/todo-J16`, continued on `codex/todo-J16-2`). This addendum supersedes only J-R19's pending witness disposition and J-R15's lookup disposition above. The historical source audit and all merge-30 routing remain unchanged.

- **J-R19 — source cut implemented, cloud verification pending.** `packages/user-management/src/newsletter/__tests__/tool-registrations.write.diagnostic-failure.test.ts` now uses the real core describer with a revoked error proxy, an ordinary error containing private details, throwing code/cause getters, and an unreadable direct cause. Each case pins the exact acknowledgement, a single log call, and its exact safe diagnostic. The ordinary error also explicitly excludes the address, token and endpoint. The old module replacement is removed; no production behavior depended on its invented throwing implementation. `newsletter/tool-registrations.write.ts:80–84` calls the concrete describer directly inside the existing outer catch. Core's `model-facing-tool-errors.ts:355–365,402–418` owns inspection failures and returns a fixed placeholder. Opus reviews the witness rewrite; the current dispatch assigns all code and tests to Codex.
- **J-R15 lookup — source cut implemented, cloud verification pending.** `packages/user-management/src/project-keys/service.ts:151–154` checks `isSiteKey` before using the same immutable `siteKeys` capture, so the missing-source throw cannot run. Only that throw is removed. New witnesses pin lookup through the captured source after replacement of the public dependency bag, and propagation of permission refusal before any writes. Existing witnesses retain Shared Key fallback when the source is absent and missing-site-row refusal.
- **J-R15 adoption — retain.** `project-keys/service.ts:50` still refuses the separately captured missing source. The round 1 getter-backed witness is unchanged at `project-keys/__tests__/service.behaviour.test.ts:103`. No common capture contract was introduced, and the combined historical two-guard proposal remains invalid.

Pinned accounting after these changes: **31 fully source-applied proposals, 1 split proposal with lookup applied and adoption retained**. This does not add a merge-30 closeout: its 106 NEXT rows, 3 held rows, 1 architectural-review row and J-R12 alias keep their prior dispositions.

The tests were edited before production code. These are preservation witnesses for no-behavior refactors, expected to pass both source forms; no failing-before-fix or red/green execution is claimed. Static declarations: diagnostic suite **2 → 4**, project-key behavior suite **13 → 15**. No test, build, install, typecheck or coverage run occurred. Fresh runtime results belong to cloud.

**NEEDS TOVU CHANGE —** after review, update J-R19 to source-applied/witness rewritten, split J-R15 into applied lookup and retained adoption, and preserve the other round 1 ledger updates. Tovu remains read only.

**NEXT SLICE —** revalidate the 79 NEXT-RUNTIME rows, starting with private invariants; separately review the previously landed J-R02 witnesses. Then revalidate the 27 NEXT-CMS rows. Preserve Ex-J:44/J-O17, Ex-J:73/J-O24, Ex-J:75/J-O18–19 and Ex-J:131/J-O05 for their existing contract/owner reviews. Finally remeasure approved cuts in cloud.
