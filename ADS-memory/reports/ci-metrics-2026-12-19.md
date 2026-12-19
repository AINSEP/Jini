# Jini CI metrics — 2026-12-19

Measured commit `139b05841b145488acbb0492854e1f36dcff8e52` from `origin/main` on Linux with Node 24.19.0 and pnpm 10.33.2. The ratchets use that same commit as their comparison base. Remote main advanced during measurement. The reporting branch remains based on the measured commit. The scanner versions were Gitleaks 8.28.0 and Semgrep 1.175.0. Report-only checks are identified even when the scanner exits nonzero. Checks without a final result are reported with whatever diagnostics were available at publication. After the fail-fast build stopped, the independent gates still ran and a continuation build attempted the remaining packages. Runtime checks that depend on sibling build outputs can fail when those outputs are missing or stale.

## Gates

| Gate | Current | Threshold | Pass/fail | Worst 5 offenders |
| --- | --- | --- | --- | --- |
| Complexity ratchet | 0 functions above either limit | Cyclomatic and cognitive ≤10, zero new, worsened or stale debt | Pass | — |
| Strict complexity (additional script) | Duplicate non-quiet run stopped, separate strict-rule diagnostic run found no score above 10 | Both scores ≤10 | Blocked | — |
| Source size ratchet | 17 debt entries (16 functions and 1 file entries), 4 accepted exceptions | ≤500 lines/file and ≤80 lines/function, no debt drift | Pass | `packages/canvas/src/annotation-canvas/react/hooks/useAnnotationCanvas.ts:179` (737 lines)<br>`packages/server/src/builtin-features.ts:222` (355 lines)<br>`packages/diagnostics/src/web-evidence/page-structure-script.ts:56` (275 lines)<br>`packages/ui/src/features/skills/react/hooks/useSkillsTab.ts:147` (259 lines)<br>`packages/chat/src/react/components/Composer.hooks.ts:10` (168 lines) |
| Dependency install | 56 workspace projects, exit 0 | Lockfile resolves and install completes | Pass | — |
| Recursive build | Exit 2, 24 TypeScript diagnostics before fail-fast | Every workspace build succeeds | Fail | packages/integrations build: src/media-providers/dispatch/__tests__/context.test.ts(88,19): error TS2741: Property 'dispatcher' is missing in type '{}' but required in type 'MediaGenerationRequestInit'.<br>packages/integrations build: src/media-providers/dispatch/__tests__/engine.test.ts(429,58): error TS2339: Property 'dispatcher' does not exist on type 'RequestInit'.<br>packages/integrations build: src/media-providers/dispatch/__tests__/engine.test.ts(438,58): error TS2339: Property 'dispatcher' does not exist on type 'RequestInit'.<br>packages/integrations build: src/media-providers/dispatch/__tests__/engine.test.ts(447,58): error TS2339: Property 'dispatcher' does not exist on type 'RequestInit'.<br>packages/integrations build: src/media-providers/dispatch/__tests__/operation-runtime.test.ts(43,3): error TS2741: Property 'dispatcher' is missing in type '{}' but required in type 'MediaGenerationRequestInit'. |
| Recursive build (--no-bail) | No completed run | Every workspace build succeeds | Not measured | packages/agentic build: src/skills/site/install-tool.ts(2,15): error TS2305: Module '"@jini-ai/core/contracts/events"' has no exported member 'AuthorizeFn'.<br>packages/agentic build: src/skills/site/layout.ts(66,69): error TS2694: Namespace '"packages/core/dist/contracts/events"' has no exported member 'AuthorizeFn'.<br>packages/plugins build: src/react/__tests__/PluginProviderSettingsDialog.focus.unit.test.tsx(54,21): error TS2345: Argument of type 'TestContainer' is not assignable to parameter of type 'Container'.<br>packages/integrations build: src/media-providers/dispatch/__tests__/context.test.ts(88,19): error TS2741: Property 'dispatcher' is missing in type '{}' but required in type 'MediaGenerationRequestInit'.<br>packages/integrations build: src/media-providers/dispatch/__tests__/engine.test.ts(429,58): error TS2339: Property 'dispatcher' does not exist on type 'RequestInit'. |
| Cookie consent client bundle size | 4,635 B client, 2,054 B extensions (gzip) | 4,672 B client, 4,608 B extensions | Pass | — |
| Standalone npm tarball size | No workspace tarball byte budget found | — | N/A | — |
| API surface | Missing generated declarations prevented comparison | Zero unapproved removals or renames | Blocked | throw new Error(`Declared API types file is missing: ${target}. Build the package before checking or updating its API baseline.`);<br>Error: Declared API types file is missing: ./dist/security/host/hooks/use-other-credentials.hooks.d.ts. Build the package before checking or updating its API baseline. |
| Guard (raw) | Runtime-cycle analyzer was killed before it produced JSON | Zero violations | Blocked | — |
| Guard drift | Runtime-cycle analyzer was killed before it produced JSON | Zero new violations or growth in tracked debt | Blocked | — |
| Capabilities index | [capabilities] ok | Zero capability index violations | Pass | — |
| Hook injection | hook-injection: ok | Zero new hardwired hooks above baseline | Pass | — |
| Why-comment ratchet | why-comments: 0 files with removed lines checked against 139b05841b145488acbb0492854e1f36dcff8e52..HEAD, 0 comment blocks lost (0 allow-listed) | Zero unaccounted deletions of protected comment blocks | Pass | — |
| Log safety ratchet | Log-safety ratchet passed: 46 raw log paths in 35 file/rule entries. | Zero new, worsened or stale raw-log debt | Pass | — |
| Error gate | Error gate (WARN mode): 316 new or worse entries | Report-only, flags new or worsened entries | Report only | New: [no-generic-failure-text] packages/admin/src/source-control/source-control-i18n/source-control-es-to-ko.ts (11)<br>New: [no-generic-failure-text] packages/admin/src/source-control/source-control-i18n/source-control-pl-to-bn.ts (10)<br>New: [no-generic-failure-text] packages/admin/src/security/i18n/security-dict-1.ts (7)<br>New: [catch-reads-error] packages/chat/src/core/assistant-client/ag-ui-transport.ts (7)<br>New: [catch-reads-error] packages/daemon/src/agent-executor/live-chat/adapters/claude-stream-json.ts (7) |
| Oxlint | 1,298 warnings, 0 errors | Zero errors, warnings permitted | Pass | `packages/platform/src/http/guarded/__tests__/client.test.ts` (42)<br>`packages/integrations/src/media-providers/dispatch/__tests__/operation-runtime.test.ts` (32)<br>`packages/cli/src/__tests__/run-command.test.ts` (29)<br>`.semgrep/tests/no-provider-error-echo.ts` (26)<br>`.semgrep/tests/react-component-options-param.tsx` (18) |
| Knip dead code / unused exports | First scan killed by runner, retry exceeded Node heap limit | Report-only (--no-exit-code) | Blocked | — |
| Dependency Cruiser | No completed run | Repository-configured dependency rules | Not measured | — |
| Cross-package imports | XP3 packages/registry/src/github-client.ts: Error: absolute JINI_DECLARATION_BASELINE_DIR required | Zero newly added cross-package imports against script baseline | Fail | XP3 packages/admin/src/agent-plugins/agent-plugins.module.ts: Error: absolute JINI_DECLARATION_BASELINE_DIR required<br>XP3 packages/admin/src/agent-plugins/controllers/agent-plugin-files.controller.ts: Error: absolute JINI_DECLARATION_BASELINE_DIR required<br>XP3 packages/admin/src/agent-plugins/controllers/agent-plugins.controller.ts: Error: absolute JINI_DECLARATION_BASELINE_DIR required<br>XP3 packages/admin/src/agent-plugins/index.ts: Error: absolute JINI_DECLARATION_BASELINE_DIR required<br>XP3 packages/admin/src/agent-plugins/models.ts: Error: absolute JINI_DECLARATION_BASELINE_DIR required |
| SonarJS quality audit | No completed run | Local ESLint/SonarJS report | Not measured | — |
| Workspace typecheck | 297 TypeScript diagnostics | Zero TypeScript failures | Fail | packages/integrations typecheck: src/media-providers/dispatch/__tests__/context.test.ts(88,19): error TS2741: Property 'dispatcher' is missing in type '{}' but required in type 'MediaGenerationRequestInit'.<br>packages/integrations typecheck: src/media-providers/dispatch/__tests__/engine.test.ts(429,58): error TS2339: Property 'dispatcher' does not exist on type 'RequestInit'.<br>packages/integrations typecheck: src/media-providers/dispatch/__tests__/engine.test.ts(438,58): error TS2339: Property 'dispatcher' does not exist on type 'RequestInit'.<br>packages/integrations typecheck: src/media-providers/dispatch/__tests__/engine.test.ts(447,58): error TS2339: Property 'dispatcher' does not exist on type 'RequestInit'.<br>packages/integrations typecheck: src/media-providers/dispatch/__tests__/operation-runtime.test.ts(43,3): error TS2741: Property 'dispatcher' is missing in type '{}' but required in type 'MediaGenerationRequestInit'. |
| Scripts typecheck | 0 TypeScript diagnostics | Zero TypeScript failures | Pass | — |
| TSRS quick typecheck | --- packages/desktop-host (exit 2) | Report-only by default | Not measured | — |
| TSRS strict typecheck | No completed run | Zero diagnostics | Not measured | — |
| Command smoke — daemon | Test Files  4 failed \| 1 passed (5), Tests  12 passed (12) | Zero failing tests | Fail | FAIL  src/agent-executor/__tests__/access-approval-transport.test.ts [ src/agent-executor/__tests__/access-approval-transport.test.ts ]<br>FAIL  src/host/__tests__/bridge.test.ts [ src/host/__tests__/bridge.test.ts ]<br>Error: Cannot find package '@jini-ai/node-adapters/fs' imported from 'packages/daemon/src/agent-executor/__tests__/node-os-ports.ts'<br>Caused by: Error: Failed to load url @jini-ai/node-adapters/fs (resolved id: @jini-ai/node-adapters/fs) in packages/daemon/src/agent-executor/__tests__/node-os-ports.ts. Does the file exist?<br>FAIL  src/agent-executor/__tests__/tool-row-folding.test.ts [ src/agent-executor/__tests__/tool-row-folding.test.ts ] |
| Command smoke — server | Test Files  2 failed (2), Tests  no tests | Zero failing tests | Fail | FAIL  src/__tests__/compose-jini-kernel.test.ts [ src/__tests__/compose-jini-kernel.test.ts ]<br>FAIL  src/__tests__/create-local-node-daemon.test.ts [ src/__tests__/create-local-node-daemon.test.ts ]<br>Error: Cannot find package '@jini-ai/daemon/live-chat/node' imported from 'packages/server/src/kernel-base.ts'<br>Caused by: Error: Failed to load url @jini-ai/daemon/live-chat/node (resolved id: @jini-ai/daemon/live-chat/node) in packages/server/src/kernel-base.ts. Does the file exist?<br>ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL  Command failed with exit code 1: vitest run --maxWorkers=2 src/__tests__/compose-jini-kernel.test.ts src/__tests__/create-local-node-daemon.test.ts |
| Command smoke — registry | Test Files  1 failed (1), Tests  1 failed (1) | Zero failing tests | Fail | FAIL  src/tool-catalog/__tests__/loads-without-driver.test.ts > neutral/adapter imports need no driver/db/Kysely/React and FTS runs with the injected host driver<br>Error: Test timed out in 30000ms.<br>ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL  Command failed with exit code 1: vitest run --maxWorkers=2 src/tool-catalog/__tests__/loads-without-driver.test.ts |
| Compiled DevOps CLI tests | ℹ tests 3, ℹ pass 0, ℹ fail 3, ℹ skipped 0 | Zero failing tests | Fail | "Error: Cannot find module 'packages/devops/dist/bin/check-package-lock.js'\n" +<br>actual: "node:internal/modules/cjs/loader:1520\n  throw err;\n  ^\n\nError: Cannot find module 'packages/devops/dist/bin/check-package-lock.js'\n    at Module._resolveFilename (node:internal/modules/cjs/loader:1517:15)\n    at wrapResolveFilename (node:internal/modules/cjs/loader:1071:27)\n    at defaultResolveImplForCJSLoading (node:internal/modules/cjs/loader:1095:10)\n    at resolveForCJSWithHooks (node:internal/modules/cjs/loader:1122:12)\n    at Module._load (node:internal/modules/cjs/loader:1294:5)\n    at wrapModuleLoad (node:internal/modules/cjs/loader:255:19)\n    at Module.executeUserEntryPoint [as runMain] (node:internal/modules/run_main:154:5)\n    at node:internal/main/run_main_module:33:47 {\n  code: 'MODULE_NOT_FOUND',\n  requireStack: []\n}\n\nNode.js v24.19.0\n",<br>ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL  @jini-ai/devops@0.7.12 test:node: `node --test test/package-lock-cli.test.mjs` |
| Integration workspace tests | Exit 0 | Zero failing tests | Pass | — |
| Canvas editor tests | Test Files  24 failed \| 33 passed (57), Tests  5 failed \| 551 passed (556) | Zero failing tests | Fail | FAIL  src/__tests__/artifact-annotation.test.tsx [ src/__tests__/artifact-annotation.test.tsx ]<br>Error: Failed to resolve import "@jini-ai/ui/canvas-support" from "src/annotation-canvas/drawing.ts". Does the file exist?<br>FAIL  src/__tests__/log-safety-n.test.tsx [ src/__tests__/log-safety-n.test.tsx ]<br>FAIL  src/html-editor/__tests__/canvas-style.test.ts [ src/html-editor/__tests__/canvas-style.test.ts ]<br>FAIL  src/html-editor/__tests__/index.test.ts [ src/html-editor/__tests__/index.test.ts ] |
| React Native app modules tests | Test Files  15 passed (15), Tests  72 passed (72) | Zero failing tests | Pass | — |
| Agent plugin Node content tests | ℹ tests 1620, ℹ pass 1611, ℹ fail 9, ℹ skipped 0 | Zero failing tests | Fail | SyntaxError: The requested module '@jini-ai/platform/fs/file-lock' does not provide an export named 'FileLockLostError'<br>SyntaxError: The requested module '@jini-ai/platform/fs/file-lock' does not provide an export named 'FileLockLostError'<br>SyntaxError: The requested module '@jini-ai/platform/fs/file-lock' does not provide an export named 'FileLockLostError'<br>SyntaxError: The requested module '@jini-ai/platform/fs/file-lock' does not provide an export named 'FileLockLostError'<br>SyntaxError: The requested module '@jini-ai/platform/fs/file-lock' does not provide an export named 'FileLockLostError' |
| Error rule fixture tests | Test Files  2 failed (2), Tests  2 failed \| 109 passed (111) | Zero failing tests | Fail | FAIL  scripts/__tests__/check-error-disclosure-callers.test.ts > the real tree has no caller outside the reviewed lists<br>Error: Test timed out in 120000ms.<br>FAIL  scripts/__tests__/check-error-gate.test.ts > precedence step 1: a sanctioned reporting module is skipped by every rule<br>Error: Test timed out in 5000ms.<br>Error: [vitest-worker]: Timeout calling "onTaskUpdate" |
| Tool-search benchmark tests | Test Files  1 passed (1), Tests  15 passed (15) | Zero failing tests | Pass | — |
| Packed-install and manifest policy tests | Test Files  3 failed \| 1 passed (4), Tests  3 failed \| 169 passed (172) | Zero failing tests | Fail | FAIL  scripts/__tests__/injection-exceptions.q2.test.ts > Q2 forwarders retired from scripts/injection-exceptions.json > leaves no workspace, shim source or surface baseline for either retired forwarder<br>AssertionError: expected true to be false // Object.is equality<br>FAIL  scripts/__tests__/optional-peer-contract.test.ts > all real default entries keep runtime libraries required and classify opt-in subpaths<br>Error: Test timed out in 120000ms.<br>FAIL  scripts/__tests__/packed-install.test.ts > ships the email editor stylesheet beside the built entry and marks it as a side effect |
| Plugin artifact integration | Test Files  1 failed (1), Tests  2 failed \| 19 passed (21) | Zero failing tests | Fail | FAIL  src/__tests__/artifact.integration.test.ts > payments-stripe: packs, installs and loads identical standalone bytes with both host SDK ABIs outside the workspace<br>StripeProviderConfigError: The Stripe payment provider was started without the payment helpers it needs, so it cannot take payments. Restart the app, if this keeps happening, copy the details into a bug report.<br>FAIL  src/__tests__/artifact.integration.test.ts > payments-stripe: the packed entry builds its errors from the helpers the domain registered, not from a copy<br>StripeProviderConfigError: The Stripe payment provider was started without the payment helpers it needs, so it cannot take payments. Restart the app, if this keeps happening, copy the details into a bug report.<br>ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL  Command failed with exit code 1: vitest run src/__tests__/artifact.integration.test.ts |
| Repository script tests | Exit 1 | Zero failing tests | Fail | Error: Channel closed<br>Serialized Error: { code: 'ERR_IPC_CHANNEL_CLOSED' } |
| Property tests | Exit 0 | Zero failing tests | Pass | — |
| Synthetic tool-search benchmark | wrote /workspace/scratch/ci-metrics/tool-search-eval-direct.json | Fixture runner completes | Pass | — |
| Packed install and import | At least 18 packages with packed-install diagnostics before the scan completed | Every standalone tarball installs and imports | Fail | @jini-ai/admin [pack] MISSING_PACKED_EXPORT: ./dist/security/host/hooks/use-other-credentials.hooks.d.ts, ./dist/security/host/hooks/use-other-credentials.hooks.js<br>@jini-ai/agent-door [pack] MISSING_PACKED_EXPORT: ./dist/index.d.ts, ./dist/index.js<br>@jini-ai/mcp [pack] MISSING_PACKED_EXPORT: ./dist/react/external-mcp/hooks/external-mcp-source-actions.d.ts, ./dist/react/external-mcp/hooks/external-mcp-source-actions.js<br>@jini-ai/daemon [pack] MISSING_PACKED_EXPORT: ./dist/surface-exchanges/site-assistant-confirm.d.ts, ./dist/surface-exchanges/site-assistant-confirm.js<br>@jini-ai/agent-runtime [pack] MISSING_PACKED_EXPORT: ./dist/native-permissions.d.ts, ./dist/native-permissions.js |
| Plugin manifests and contents | > node --import tsx ./scripts/check-plugin-packages.ts && node --import tsx ./scripts/check-agent-plugin-content.ts | Zero plugin package or content violations | Pass | — |
| Packed plugin manifests | No completed run | Zero packed plugin manifest violations | Not measured | — |
| CMS published layout | ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL  @jini-ai/cms@0.7.24 check:packaging: `node scripts/check-packaging.mjs` | Zero published-layout violations | Fail | ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL  @jini-ai/cms@0.7.24 check:packaging: `node scripts/check-packaging.mjs` |
| Expo fixture checkout and install | added 585 packages in 1m | Pinned fixture lock installs | Pass | — |
| Metro tarball pack | {"output":"/workspace/scratch/ci-metrics/metro-pack","nativeTarball":"/workspace/scratch/ci-metrics/metro-pack/jini-ai-rn-app-modules-0.0.0.tgz","coreTarball":"/workspace/scratch/ci-metrics/metro-pack/jini-ai-core-0.7.28.tgz"} | Both archives produced | Pass | — |
| Metro Android and iOS smoke | Metro smoke passed: android and ios resolved @jini-ai/rn-app-modules/notifications to the installed dist target. | Both platforms resolve the installed archive | Pass | — |
| Gitleaks event scan | 0 findings (measured main-to-HEAD range was empty) | Report-only, 0 findings for a clean scan | Report only | — |
| Gitleaks full history | 1,891 findings across all local refs | Report-only, 0 findings for a clean scan | Report only | — |
| Semgrep custom rule regressions | 6/6: ✓ All tests passed | All rule fixtures pass | Pass | — |
| Semgrep application scan (CI rules) | Registry proxy returned HTTP 403, no readable scan report | Report-only | Blocked | semgrep.dev/c/p/typescript |
| Semgrep application scan (local rules) | 0 findings, 0 scanner errors | Report-only, PR baseline | Report only | — |
| Semgrep application scan (local rules, full tree) | Exceeded the CI job’s 20-minute time budget without a report | Report-only | Blocked | — |
| Plugin catalog generation and tests | Exit 1 | Generation and all catalog tests pass | Fail | SyntaxError: The requested module '@jini-ai/platform/fs/file-lock' does not provide an export named 'FileLockTimeoutError' |
| Tracked plugin catalog tests | Test Files  1 failed (1), Tests  61 failed \| 20 passed (81) | Zero failing tests | Fail | FAIL  __tests__/catalog.test.ts > standalone plugin catalog > 'agent' 'ai-engineering' matches its real package, publisher, path and contract<br>FAIL  __tests__/catalog.test.ts > standalone plugin catalog > 'agent' 'ainsep-browser' matches its real package, publisher, path and contract<br>FAIL  __tests__/catalog.test.ts > standalone plugin catalog > 'agent' 'calendar' matches its real package, publisher, path and contract<br>FAIL  __tests__/catalog.test.ts > standalone plugin catalog > 'agent' 'calendly' matches its real package, publisher, path and contract<br>FAIL  __tests__/catalog.test.ts > standalone plugin catalog > 'agent' 'charts-echarts' matches its real package, publisher, path and contract |
| SonarQube Cloud | Disabled in CI | — | N/A | — |
| Candidate verification | Workflow-dispatch merge-candidate job only | Checkout matches requested candidate SHA and first parent | N/A | — |
| CI blocking summary step | `guard-drift-direct`, `type-workspaces`, `agent-content` | Guard drift, typecheck and agent plugin content all pass | Fail | — |
| Package coverage | 48/55 measured, 14 packages emitted threshold failures | Package-local Vitest config | See coverage table | @jini-ai/agentic<br>@jini-ai/canvas<br>@jini-ai/cli<br>@jini-ai/desktop-host<br>@jini-ai/diagnostics |

## Ten highest complexity scores

The CI ratchet found no functions over 10. A separate diagnostic run of the strict ESLint script found 857 functions with a score of 10. The ten ties shown here are ordered by file and line. A listed score covers only the rule that emitted it above the diagnostic cutoff of 8.

1. `installInternalLinkInterceptor.onClick` (`packages/admin/src/browser/navigation.ts:154`, cyclomatic 10, cognitive 9)
2. `createCommentSettingsSaver.save` (`packages/admin/src/comments/controllers/comment-settings.controller.ts:13`, cyclomatic 10)
3. `describeNonJsonValue` (`packages/admin/src/core/entities/rules.ts:93`, cyclomatic 10)
4. `findFieldProblems` (`packages/admin/src/core/entities/rules.ts:395`, cognitive 10)
5. `buildNav` (`packages/admin/src/core/manifest/rules.ts:54`, cyclomatic 10)
6. `formatTemporal` (`packages/admin/src/forms/html-rules.ts:81`, cyclomatic 10)
7. `FormSubmissions` (`packages/admin/src/forms/react/components/FormSubmissions.tsx:19`, cyclomatic 10)
8. `buildEditFields.FIELD_DEFS.map callback` (`packages/admin/src/media/react/hooks/EditMediaPanel.hooks.ts:41`, cyclomatic 10)
9. `useUploadButton` (`packages/admin/src/media/react/hooks/UploadButton.hooks.ts:69`, cyclomatic 10)
10. `themePagesDisplayState` (`packages/admin/src/pages/hooks/use-theme-pages.hooks.ts:116`, cyclomatic 10)

## Per-package coverage

Sorted by line coverage ascending, then branch coverage. The package's `test:coverage` script takes precedence, with `vitest run --coverage` used for fallback. The numbers follow each package’s configured instrumented scope. The notes example uses its own Node test runner with built-in coverage. Vitest may also enforce statements, functions, and scoped thresholds beyond the line and branch floors shown. Vitest emitted partial reports for some failed suites because coverage reporting on test failure was enabled. Any fallback shard is a partial measurement and cannot establish a package-wide pass. A dash indicates no measurement or no instrumented branches. An interrupted full-suite run has a package-wide result only if Vitest emitted a full coverage report. Any reported shard is identified in its row.

| Package | Line coverage | Branch coverage | Line / branch floor | Run result |
| --- | --- | --- | --- | --- |
| @jini-example/cookie-consent-standalone | 0.00% | 0.00% | — | No Vitest tests |
| @jini-example/minimal-host | 0.00% | 66.66% | — | Failed, partial coverage after suite failure, test timeout |
| @jini-ai/db | 3.72% | 71.42% | — | Failed, shown: fallback shard 1/40 only |
| @jini-ai/platform | 6.95% | 70.31% | 99% / 99% | No completed full run, fallback shard 1/40 only |
| @jini-ai/cms | 6.97% | 63.13% | — | Timed out, shown: fallback shard 1/50 only, test timeout |
| @jini-ai/provider-plugins | 7.92% | 100.00% | 8 scoped rule sets | Timed out, shown: fallback shard 1/40 only, test timeout, Configured scope is payments-stripe |
| @jini-ai/core | 8.60% | 88.71% | 99% / 99% | Timed out, shown: fallback shard 1/20 only, test timeout |
| @jini-ai/user-management | 9.78% | 68.09% | — | Timed out, shown: fallback shard 1/40 only, test timeout |
| @jini-example/neutral-host | 9.85% | 100.00% | — | Failed, partial coverage after suite failure |
| @jini-app/reference-web | 11.49% | 78.68% | — | Failed, partial coverage after suite failure, workspace import or export failure, Vitest suite only |
| @jini-ai/admin | 12.71% | 68.88% | — | Timed out, shown: fallback shard 1/20 only, test timeout |
| @jini-app/reference-desktop | 29.28% | 74.13% | — | Pass |
| @jini-ai/plugins | 30.71% | 80.99% | — | Timed out, shown: fallback shard 1/10 only |
| @jini-ai/agent-plugins | 37.18% | 82.42% | — | Timed out, shown: fallback shard 1/10 only, test timeout, Node content suites reported separately |
| @jini-ai/agent-runtime | 38.40% | 78.47% | 99.9% / 99.9% | Timed out, shown: fallback shard 1/10 only, test timeout |
| @jini-ai/plugin-fixture-provider | 40.54% | 85.71% | — | Pass |
| @jini-ai/server | 43.57% | 100.00% | 100% / 100% | Failed, threshold failure, 3 coverage threshold diagnostics |
| @jini-ai/canvas | 57.91% | 89.93% | 99.98% / 99.8% | Failed, threshold failure, 4 coverage threshold diagnostics |
| @jini-ai/rn-app-modules | 76.35% | 79.90% | — | Failed, partial coverage after suite failure, test timeout |
| @jini-ai/plugin-catalog | 85.71% | 95.71% | — | Failed, partial coverage after suite failure |
| @jini-ai/agent-door | 86.59% | 86.91% | — | Failed, partial coverage after suite failure, workspace import or export failure |
| @jini-ai/sidecar | 90.07% | 97.90% | 100% / 98% | Failed, threshold failure, 4 coverage threshold diagnostics |
| @jini-ai/theming | 95.92% | 82.07% | — | Failed, partial coverage after suite failure, test timeout |
| @jini-ai/search | 96.44% | 100.00% | 100% / 100% per file | Failed, threshold failure, 3 coverage threshold diagnostics |
| @jini-ai/commerce | 96.49% | 98.14% | 15 scoped rule sets | Failed, partial coverage after suite failure, test timeout |
| @jini-ai/file-processor | 96.53% | 84.05% | — | Pass |
| @jini-ai/diagnostics | 96.63% | 99.02% | 100% / 100% | Failed, threshold failure, 4 coverage threshold diagnostics |
| @jini-ai/oauth | 96.86% | 99.90% | — | Pass |
| @jini-ai/voice | 97.25% | 96.17% | — | Pass |
| @jini-ai/protocol | 97.89% | 97.74% | 98% / 98% | Failed, threshold failure, 4 coverage threshold diagnostics |
| @jini-ai/http-kit | 98.44% | 96.35% | 100% / 100% | Failed, threshold failure, 4 coverage threshold diagnostics |
| @jini-ai/agentic | 98.71% | 94.65% | 98% / 98% | Failed, threshold failure, 1 coverage threshold diagnostics |
| @jini-ai/ui-kit | 98.90% | 99.72% | — | Failed, partial coverage after suite failure, test timeout |
| @jini-ai/cookie-consent | 98.94% | 98.39% | — | Pass |
| @jini-example/notes-app | 99.13% | 88.97% | — | Pass, Node built-in coverage for the node:test suite |
| @jini-ai/desktop-host | 99.13% | 99.02% | 100% / 100% | Failed, threshold failure, 4 coverage threshold diagnostics |
| @jini-ai/artifacts | 99.61% | 99.02% | — | Pass |
| @jini-ai/vibecoding | 99.63% | 96.83% | — | Failed, partial coverage after suite failure, test timeout |
| @jini-ai/memory | 99.65% | 99.64% | 100% / 100% | Failed, threshold failure, 4 coverage threshold diagnostics |
| @jini-ai/cli | 99.82% | 100.00% | 100% / 99% | Failed, threshold failure, 3 coverage threshold diagnostics |
| @jini-ai/registry | 99.85% | 97.45% | 99% / 99% | Failed, threshold failure, 1 coverage threshold diagnostics |
| @jini-ai/infra | 99.86% | 98.47% | 100% / 100% | Failed, threshold failure, 3 coverage threshold diagnostics |
| @jini-ai/capability-providers | 99.90% | 99.77% | — | Pass |
| @jini-ai/sandbox | 100.00% | 99.73% | 100% / 100% | Failed, threshold failure, 1 coverage threshold diagnostics |
| @jini-ai/analytics | 100.00% | 99.85% | — | Pass |
| @jini-ai/cms-forms | 100.00% | 100.00% | — | Pass |
| @jini-ai/node-adapters | 100.00% | 100.00% | 100% / 100% | Pass |
| @jini-app/nlweb-demo | 100.00% | 100.00% | 100% / 100% | Pass |
| @jini-ai/chat | — | — | 98% / 98% | Timed out, test timeout |
| @jini-ai/daemon | — | — | 98% / 98% | Timed out |
| @jini-ai/devops | — | — | 99.7% / 95.9% | No completed run |
| @jini-ai/integration-tests | — | — | — | No instrumented lines, Integration harness coverage |
| @jini-ai/integrations | — | — | 100% / 100% | Run failed before coverage |
| @jini-ai/mcp | — | — | 100% / 100% | No completed run |
| @jini-ai/ui | — | — | 99.98% / 99.8% | No completed run |
