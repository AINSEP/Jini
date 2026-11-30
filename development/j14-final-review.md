# J14: August sweep evidence in the final review

Status: **PARTIAL — review tooling ready, current executor responsibilities mapped,
and a cleanup failure contained; no new runtime evidence.**

The August handoff records an uncommitted sweep based on `9a13c824`. It does not
identify a committed endpoint. Pin the actual review base and head before drawing
conclusions; comparing that August base to today's main includes subsequent work
and is not an isolated sweep review.

## Existing evidence to reuse

| August concern | Current evidence | Remaining proof |
| --- | --- | --- |
| Packed UI Icon exports | `scripts/__tests__/public-tarball-surface.integration.test.ts:46` checks `Icon`, `IconName`, and absence of `ICON_RENDERERS` in a real archive. The same suite checks declared targets in five archives. | Run after fresh cloud builds; source code alone is not a passing result. |
| Provider seams reached the public barrel | `packages/agent-runtime/src/index.ts:86` still exports providers; `src/providers/index.ts:30` explicitly exports several sweep helpers. The packed contract at `scripts/__tests__/public-tarball-surface.integration.test.ts:66` preserves four representative helpers. | Owner compatibility decision before removing already-public helpers; stay on 0.x. |
| A2UI leakage | `scripts/__tests__/public-tarball-surface.integration.test.ts:73` checks private schemas at the current `protocol/a2ui` entry. | Run that test; review other sweep helper symbols separately from schemas. The historical `agentic/a2ui` path is obsolete. |
| Untested executor wrappers | `packages/daemon/src/agent-executor.ts:10` now forwards to split modules; current phase mapping and selected sequencing/failure witnesses are recorded below. | Run the selected witnesses and the new diagnostic-sink regressions. Broader historical sample dispositions still need a pinned range. |
| No live ACP smoke | `examples/minimal-host/src/acp-fixture.test.ts:14` now drives a Node subprocess through the executor, checks a permission exchange, completion and emitted payloads. | Execute in cloud. This fixture does not prove compatibility with installed vendor ACP/pi CLIs. |
| Old green/red counts | `todo.md:89` records historical suite counts and known failures. | Capture fresh revision, setup, commands, exit codes and outputs. Historical counts are not current baselines. |

## Round 2: executor phase review

Reviewed the source at starting commit `dbd42e92adb2231ade2eab78daf2ae0459f7f8a6`
plus this working diff. That identifies this review's input, **not** the missing
August endpoint. The historical handoff's batch 6 counts remain historical.
The phase numbers below survive in the current source's comments; they no longer
describe one linear 15-call function. `createLaunchRunner` awaits `admit`,
`prepare`, `stage`, then `handoff`, while those responsibilities call the helpers.

Paths in this table are under `packages/daemon/src/agent-executor/`;
test names refer to `__tests__/`. These are source witnesses to run in cloud,
not passing execution results or a completed random 10% sample.

| Historical phase | Current responsibility | Selected witness / review lead |
| --- | --- | --- |
| 1: definition and compatibility | `launch.ts`: `prepareRunContext` / `resolveDefAndStreamFormat` in admission | `agent-executor.test.ts`: unknown-agent and unsupported-format cases; `launch-defaults-and-staging.test.ts`: typed native-policy refusal before spawn. |
| 2: attachment delivery and argv limits | `launch.ts`: `admitLaunch` / `resolveImageDeliveryAndArgvBudget`; final argv variants are fitted later in `prepareLaunchInvocation` | `attachment-stdin.test.ts`; refusal assertions in `launch-defaults-and-staging.test.ts`. Final invocation validation precedes selection confirmation and spawn. |
| 3: environment and binary resolution | `launch.ts`: `resolveRunLaunch` / `resolveRunEnv` / `resolveLaunch` | `launch-defaults-and-staging.test.ts`: host PATH resolution with recorded child environment; `host-env-ports.test.ts`. |
| 4: prompt and log staging | `launch.ts`: `prepareLaunchInputs` / `stagePromptFile` / `stageLogFile` | Prompt staging is awaited before log staging, so log-stage failure has one previously staged prompt to release. Existing `agent-executor.test.ts` staging cases are reusable. |
| 5: MCP resolution | `mcp-bridge.ts`: `resolveMcpBridgeForRun`; `launch.ts`: `prepareRunHttpMcp` | `strategy-dispatch.test.ts`: unbound delivery refuses before acquiring a credential; `launch-defaults-and-staging.test.ts`: required HTTP failure never falls back or mints a stdio credential. |
| 6: runtime context and child environment | `launch.ts`: `computeRuntimeContext` in prepare; `computeChildEnv` after configuration staging | `launch-characterization.test.ts`: staged paths and session identity; `split-parity.test.ts`: preserved MCP servers/instructions and credential placement. |
| 7: runtime lock | `handoff.ts`: `acquireRuntimeLockIfConfigured`; `launch.ts`: `createLaunchLock` | `r8a-characterization.test.ts`: lock held while child lives, released at exit before file cleanup at close; synchronous spawn failure releases lock before files. |
| 8: prompt overlay | `launch.ts`: `resolveRunOverlay` is deliberately hoisted into admission before prompt staging | `launch-characterization.test.ts`: absent overlays and declared delivery; `launch-defaults-and-staging.test.ts`: per-run overlays when starts overtake one another. |
| 9: build arguments | `launch.ts`: `stageLaunchConfiguration` / `buildRunArgs` / `buildAgentBuildArgsOptions` | `launch-characterization.test.ts`: option presence and invalid permission mode; `agent-executor.test.ts`: throwing `buildArgs` paths. Failure releases staging before the typed pre-spawn failure. |
| 10: MCP, runtime home and overlay configuration | `launch.ts`: `stageLaunchConfiguration`; `mcp-bridge.ts`, `run-home.ts`, `staged-config-dir.ts` | `codex-home-cleanup.test.ts`, `codex-staging-policy.test.ts`, `mcp-bridge-staging.test.ts`; `launch-defaults-and-staging.test.ts`: staged overlay removed when spawn throws. |
| 11: final command budgets | `launch.ts`: `prepareLaunchInvocation` / `guardWindowsCommandLineBudget` | `r8a-characterization.test.ts`: argument fidelity for Linux and Windows command shims; budget-refusal cases remain in `agent-executor.test.ts`. |
| 12–13: spawn and confirmation | `launch.ts`: `handoffLaunch` calls synchronous `spawnAgentChildProcess`, attaches exit/input listeners, then awaits `confirmChildSpawned` | `r8a-characterization.test.ts`: microtask `'error'` is heard; `split-parity.test.ts`: spawn result is synchronous and entry identities match. Source preserves the timing fix from the August handoff. |
| 14: lock handoff watcher | `handoff.ts`: `armHandoffWatcher`, called only after spawn confirmation | `split-parity.test.ts`: release only after watcher resolves/rejects; no watcher means no premature release. |
| 15: prompt dispatch and terminal cleanup | `launch.ts`: `dispatchPrompt`; `child-lifecycle.ts`, `acp-events.ts`, `pi-rpc-events.ts`, `event-cleanup.ts` | `child-events-characterization.test.ts`: drain before finish, cancellation during drain, parser feed/flush failures; `native-events-characterization.test.ts`: attach teardown/release order and original failure identity. New cleanup regressions are described next. |

Static dispositions for the selected high-risk paths:

- **Preserved in inspected source:** spawn and listener registration share a
  synchronous turn; runtime lock release listens to process exit, independently of
  stdio close; buffered output is flushed and its FIFO drained before finishing;
  native attach failures await teardown and resource release before the typed
  launch failure. Existing witnesses test these behaviors rather than obsolete
  wrapper names. Runtime and mutation proof remain pending.
- **Defect found and changed:** `terminateChildTreeBestEffort` called the host's
  `onCleanupFailure` directly after a tree-stop failure. A throwing sink rejected
  this supposedly contained promise before reaching the fallback `SIGKILL`.
  Cancellation callers use `void`; native attach callers await it before staged
  release and their typed failure. The helper now uses the existing guarded
  diagnostic reporter, retaining the original tree error and phase. A broken
  diagnostic sink cannot prevent the fallback attempt.
- **New witnesses:** `event-cleanup.unit.test.ts` adds nine parameterized cases
  (list/collect/stop failure × available/throwing/already-killed child), plus one
  real in-memory lifecycle composition case. The latter emits exit/close only
  from the fallback kill, then checks cancelled state and lock/file cleanup order.
  Tests were authored before the fix, but neither red nor green was executed.
- **Remaining cleanup lead:** `createLaunchCleanup` awaits cleanup operations in
  sequence and stops on the first rejection. The existing last test in
  `agent-executor.test.ts`, named `a failed prompt cleanup skips later staged log
  cleanup (reported, not fixed)`, explicitly characterizes the leak. Best-effort
  removal of all independently owned staged resources needs its own regression
  and implementation slice; this change only protects process termination from
  a throwing diagnostic sink.

No obsolete wrappers were recreated or removed. No current pass count, coverage,
mutation result, compatibility-policy decision, or fresh lint baseline follows
from this source review.

## Assertion review command

The portable, read-only tool requires two revisions and explicit paths. For a
pinned final refactor range, run from the repository root in cloud:

```sh
node --import tsx scripts/review-test-assertions.ts "$REVIEW_BASE" "$REVIEW_HEAD" -- \
  packages/agent-runtime/src packages/daemon/src packages/ui/src \
  packages/agentic/src packages/protocol/src packages/memory/src \
  packages/admin/src packages/http-kit/src packages/renderers-react/src
```

It resolves both revisions to commit IDs and prints JSON. It never checks out,
builds, installs, executes tests or changes Git state. Uncommitted changes are not
included. Paths use Git's normal repository-relative pathspec semantics; pass the
literal owning directories/files shown above, without globs.

Review `sample.required` first: files with removed assertion expressions, removed
test registrations or newly restricted registrations/suites. An added assertion
in another test cannot cancel an old test's removed assertion, and duplicate
assertions are compared as a multiset. Deleted files stay visible. Entries retain
their old line numbers for removals and new line numbers for restrictions.

Then review `sample.sampled`: a deterministic, SHA-256-ordered 10% of the other
changed test files, rounded up. Input ordering does not affect the selection.
Required files are additional; they are never dropped to meet a sample budget.
Pair each selected test file with its changed implementation. Use the existing
`test-design` assertion, negative-path, mock-only and mutation checklists. Widen
the human sample only if a repeated pattern warrants it.

For every candidate record **preserved**, **weakened**, or **needs runtime proof**,
with the relevant before/after assertion and source behavior. Legitimate test
renames, moves and changed expected values also generate leads; a removal is not
automatically a defect. No threshold or baseline changes are part of this review.

## Interpretation limits

- Counts are static Vitest registration counts, not expanded runnable test totals.
  `it.each` is one registration. Obtain actual test totals from cloud runner output.
- Recognition covers direct `expect(...).matcher(...)` chains (including
  `not`/`resolves`/`rejects`) and named `it`/`test`/`describe` calls. Import aliases,
  custom test/assertion wrappers, Node `assert` calls, computed matchers, `expect.poll`
  and dynamically supplied title variables require manual review.
- Assertions in standalone helpers have an empty scope. Registration names and
  suite ancestry scope assertions, without control-flow or type analysis. A
  moved assertion can be a false positive; adding a condition around an unchanged
  assertion can escape detection. Static counts do not prove reachability.
- The tool assumes syntactically valid source and reports expression changes,
  not semantic assertion strength. Mutation checks and runtime evidence remain
  required for claims that a selected test can fail on a meaningful regression.

## Cloud checks

Run the new tests before using the report:

```sh
pnpm exec vitest run scripts/__tests__/test-assertion-review.unit.test.ts \
  scripts/__tests__/review-test-assertions.unit.test.ts \
  scripts/__tests__/script-entrypoints.test.ts
```

Run the new executor regression and its selected neighbouring witnesses through
the package runner after normal cloud setup:

```sh
npm --prefix packages/daemon run test -- \
  src/agent-executor/__tests__/event-cleanup.unit.test.ts \
  src/agent-executor/__tests__/r8a-characterization.test.ts \
  src/agent-executor/__tests__/split-parity.test.ts \
  src/agent-executor/__tests__/child-events-characterization.test.ts \
  src/agent-executor/__tests__/native-events-characterization.test.ts
```

For the new regression, revert just the guarded diagnostic call in
`terminateChildTreeBestEffort` to its previous direct call and confirm the nine
containment cases reject with the sink error; the composition case must fail
because fallback signalling no longer drives child close. Restore the guard,
then run the impacted package suite. Keep actual exit status and output; the
composition regression on the old code may surface an unhandled rejection and
time out awaiting terminal state. This mutation has not been executed locally.

Then run the scoped review command, save its JSON with the resolved revisions,
and attach the human dispositions to the final review sample. Separately run the
existing tarball and minimal-host suites after the normal fresh cloud build, and
refresh lint/guard/package-test baselines without importing August pass counts.
