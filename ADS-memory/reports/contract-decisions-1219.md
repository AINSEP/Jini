# Contract decisions · 1219

Baseline `origin/main` at `911646178`. Paths are relative to the repository root. PR references describe unmerged work at the cited revisions. This report consolidates seven decisions from the gap lists against #212 (`41a1d601c`, `ADS-memory/reports/contracts-1219/`). Interfaces show proposed integration boundaries. Referenced types retain their owning package's semantics.

## Consumer C 2 · Command approval and undo

“Current” can select a different record while someone considers approval.<br>
A retry through MCP can reach another executor and lose both the original selection and the undo history.

**Evidence.** `packages/core/src/tool-registry.ts:369` registers tools, `packages/mcp/src/server/command-surface.ts:69` dispatches and `packages/daemon/src/tool-executor.ts:76` holds pending confirmations. #215 (`bb8c3713e`) already defines Preview and Target in `packages/core/src/command-lifecycle.ts:4` and DurableCommandJournal at `packages/core/src/command-lifecycle.ts:179`.

The existing gate recomputes the plan at `packages/core/src/gated-mutations/gateway.ts:213`. Preserve stricter domain checks such as human-only deletes at `packages/devops/src/dns/approval.ts:87`. No separate open freshness PR surfaced. #215's commit path at `packages/daemon/src/command-lifecycle.ts:121` is the integration point. Map confirmed plan or version drift to `CHANGED` and retire as aborted. Keep invocation ID misuse distinct from target drift. Preserve #184's scoped dispatch and paging.

**Decision.** Lift the host's freshness rule into a new strict registration surface in `@jini-ai/core`. Require this declaration for **every** approval-gated command, including irreversible commands and undo. Validate at registration and reject unclassified dynamic gates before prompting. Keep ungated registrations unchanged. Hosts supply authenticated actor, stable invocation ID, reader, clock, policy and transactional storage.

```ts
interface ApprovalBinding {
  readonly definitionVersion: string
  readonly freshness:
    | { kind: "revision"; readRevision(actor: Actor, inputJson: string):
        Promise<readonly Target[]> }
    | { kind: "stateless"; reason: string }
}
```

Use #215's resolver as the reader for reversible tools. Only genuinely target-free actions may explicitly opt out with a reviewed reason. They bind canonical input, actor, operation, tool definition, action and expiry without fabricating an empty reversible Preview. No default. For stateful calls freeze those fields and sorted unique kind/id/version triples in the journal before prompting. Display the precise effect and targets. Both registry and MCP enter the same daemon gate. Never accept a caller-supplied preview.

**Rejected alternatives and failure behavior.** Re-resolving “current” for execution permits substitution. After acceptance re-read the selection and revisions, compare the entire binding and refuse drift with `CHANGED`, retiring the approval and requiring a new invocation. Reader errors deny execution. Recheck policy, run, expiry and versions atomically with the write against frozen IDs to close the final race. Refuse unsupported atomicity. Commit result, invocation transition, audit outbox and expiring owner-scoped receipt with sealed inverse and post-versions together. Exposing inverse arguments would leak data and allow edits. Return only an opaque receipt ID alongside the public result.

For `command.undo`, resolve the receipt server-side under the same principal and scope, allow a new run, require both permissions and fresh approval of post-versions. Consume once with restore, advance versions and purge the inverse. Hide foreign, expired and spent IDs. Recover lost replies from the authorized committed record before retrying. Never repeat an uncertain effect.

**Tests.** Run both entry points against a real transactional adapter. Reject missing declarations, invalid opt-outs and forged targets. Exercise stateless success, switched selection, one changed row, read failure, revocation and a write between read and commit. Assert zero effects on refusal. Inject rollback, restart after lost reply and race two undos. Check one restore and no inverse in traces.

## Consumer C 7 · Browser companion

A registration file can outlive the companion or describe multiple live sessions.<br>
A tool ID reused after a browser switch must never redirect a running call.

**Evidence.** `packages/agent-plugins/ainsep-browser/launch-mcp.mjs:31` validates registration and `packages/agent-plugins/ainsep-browser/launch-mcp.mjs:68` inherits stdio. `packages/mcp/src/server/tools/browser-bridge-tools.ts:76` already stages switches with target-specific handles.

**Decision.** Adopt #212's live client in `@jini-ai/mcp`. The host authenticates a separate local control channel, derives BrowserOwner (scope, principal, run) from dispatch and supplies cancellation and a lease-specific bridge. The companion controls the browsers and authorizes inventory. BrowserView contains an opaque session ID, generation, display label and allowed tool IDs.

```ts
interface LiveCompanion<B> {
  list(signal: AbortSignal): Promise<readonly BrowserView[]>
  bind(owner: BrowserOwner, view: BrowserView, signal: AbortSignal):
    Promise<{ bridge: B; release(): Promise<void> }>
  close(): void
}
```

Negotiate v1 with inventory and run-bind capabilities. Serialize bounded (64 KiB) JSON exchanges with fresh connection nonce, increasing sequence and matching response operation. List authorized live views only. Atomically reserve one owner for the exact listed generation and tool set. Check returned owner and view before publishing. Keep the opaque, expiring lease inside the bridge. Enforce generation, owner, lease and current tool policy on each call.

**Rejected alternatives and failure behavior.** Polling the file cannot prove liveness. Extra stdio frames corrupt MCP. Preserve legacy launch and return unsupported for explicit binding on legacy peers. Never fall back to the active tab. Failed staging releases only the candidate. On success abort old calls and retire their handle before exposing the replacement. Revoke on run end, expiry, disconnect or generation change. Abort, malformed frames, replay or a lost bind reply close the channel and invalidate its leases. Release is idempotent. Reconnect requires a fresh list and explicit bind without replaying actions.

**Tests.** Race two owners, spoof replies, reuse tool IDs across sessions and change generation during bind. Verify failed switches preserve the original handle, stale calls cannot dispatch, dropped replies release leases and legacy stdio stays byte-identical.

## Consumer C 11 · Sealed OAuth registration migration

An editable provider record cannot prove where a legacy grant was issued.<br>
A guessed audience can expose tokens, and a concurrent migration can overwrite a rotation.

**Evidence.** `packages/integrations/src/api-connections/hosted-mcp/sign-in.ts:89` uses the provider endpoint and `packages/integrations/src/api-connections/hosted-mcp/sign-in.ts:129` has a URL fallback. `packages/integrations/src/api-connections/hosted-mcp/oauth-row-writes.ts:42` compares prior ciphertext. #217 (`8afc48e99`) defines evidence and fencing in `packages/integrations/src/api-connections/issuance.ts:35`. Its O2 store enforcement remains incomplete. #216 (`544176c97`, `feat/credentialed-http-201-10`) defines StrictGuard in `packages/core/src/contracts/runtime/http.ts:56`.

**Decision.** Adopt #217's IssuanceSource and GrantFence in `@jini-ai/integrations/api-connections`. The host supplies authenticated historical records, keyring, fenced store and #216's guarded transport. Resolve evidence once per GrantKey (owner, server, incarnation, grant) and exact prior sealed version, including for shared owners.

```ts
interface IssuanceSource {
  verified(key: GrantKey, prior: GrantVersion): Promise<IssuanceV2 | null>
}
```

| Field | Required evidence from the original sealed owner payload or immutable authenticated issuance record |
| --- | --- |
| Static registration | Exact client and issuing configuration revision |
| Dynamic registration | Original registration endpoint and returned client registration |
| Issuer and token endpoint | Provider snapshot used for that grant |
| Resource and scopes | Actual request audience or proven omission (`null`), plus recorded grant scopes |

**Rejected alternatives and failure behavior.** Current discovery, cache entries and server URLs prove no historical binding. Blanket reconnect discards provable grants. Missing or conflicting evidence returns null and durably blocks use pending reauthorization. Outages throw and leave the grant unusable until reread. Never downgrade corrupt v2 or log secrets.

Deploy dual readers, drain old writers and enforce exclusion in storage before enabling migration. Under a live exclusive epoch reread and authenticate. Skip verified current grants. Compare identity, edit version, grant revision and ciphertext on replace. Reseal tokens with issuance and authenticated identity, preserving unrelated fields and advancing only grant revision. On conflict reread. Fence callback, rotation, rekey, revoke and erasure too. Persist in-flight before refresh, authorize the exact destination through #216 and refuse redirects. A lost epoch or uncertain redemption blocks resends until reconciliation. Publish tokens only after fenced persistence. Keep migration disabled until all writers conform.

**Tests.** Run static, dynamic, shared and omitted-resource fixtures twice. Swap ciphertext, change editable URLs, omit proof and corrupt v2. Assert no unsafe sends. Race legacy writes and refresh against migration, interrupt after redemption and verify restart cannot reuse a token or lose a newer grant.

## Consumer C 14 · Host checks

Repository scripts assume particular debt files, sibling paths and exclusions.<br>
Copying those assumptions can silently remove another repository's code from review.

**Evidence.** `scripts/check-complexity.mjs:3` keys debt by file, qualified function and rule. `scripts/check-complexity.mjs:146` loads trusted base debt. `scripts/check-why-comments.mjs:18` configures report exclusions and sibling discovery. #214 (`8ccf39ba5`) supplies the profile in `packages/devops/src/host-checks/profile.ts:3` and parser at `packages/devops/src/host-checks/profile.ts:111`.

The message-based identity at `packages/devops/src/checks/complexity-debt.ts:12` cannot safely match the script's qualified functions. Keep that existing comparator available for its original callers.

**Decision.** Adopt #214's Node entry `@jini-ai/devops/host-checks` for these two checks. Use its existing HostProfile type, shown structurally below. The host wrapper supplies reviewed JSON, workspace root, immutable base/head commit IDs, pinned analyzers and explicit corpus mappings. Keep existing scripts and defaults through parity testing.

```ts
interface HostProfile {
  version: 1
  roots: readonly string[]
  include: readonly string[]
  exclude: readonly string[]
  corpusExclude: readonly string[]
  complexity?: { debt: string; cyclomatic: number; cognitive: number }
  whyComments?: { debt: string; additionalRoots: readonly string[] }
}
```

Apply anchored includes then exclusions to repository-relative sources. Corpus exclusions affect only searches for surviving comments. Preserve existing debt formats, stable identities and reasons. Compare allowances against trusted base before comparing head findings. Keep both complexity limits at 10 here. Sort by check, path, numeric line and ID.

**Rejected alternatives and failure behavior.** Forking scripts diverges on identity rules. Loading executable configuration from head lets a change disable its own checks. Reject unknown keys, missing checks, empty selections, unsafe limits, symlinks, path escapes, duplicate identities and missing debt inputs. No baseline writes. Exit 2 on invalid or incomplete analysis and discard partial results. Exit 1 for violations including debt growth and stale allowances, 0 only for clean runs.

**Tests.** Compare legacy and new CLI findings on pinned trees with moved comments, quoted reports, renamed functions and increased allowances. Shuffle file order and compare JSON bytes. Exercise missing commits, escaping sibling roots, analyzer failure and a second repository with distinct paths.

## Second consumer 9 · Subject erasure

Intake freezes the participants, but a pending response leaves no durable progress record.<br>
Advancing today's revision for that response would skip unfinished deletion.

**Evidence.** `packages/infra/src/subject-erasure/index.ts:35` defines revision as completions, `packages/infra/src/subject-erasure/index.ts:107` indexes by it and `packages/infra/src/subject-erasure/index.ts:155` builds a stable replay key. Intake copies IDs and versions at `packages/infra/src/subject-erasure/index.ts:172`.

**Decision.** Add #212's v2 repository alongside v1 in `@jini-ai/infra/subject-erasure`. Hosts supply ordered phase definitions, versioned participants, a cross-process subject lock, scoped storage, clock, retry scheduler and authorization.

```ts
type ErasurePhase = { id: string; steps: readonly ErasureStep[] }
type StepOutcome = "pending" | "completed" | "failed"
type LedgerV2 = {
  schema: 2; locator: ErasureLocator; revision: number
  phases: readonly ErasurePhase[]
  states: readonly { step: ErasureStep; attempts: number; outcome: StepOutcome | "waiting" }[]
  receipt: ErasureReceipt | null
}
interface ErasureRepoV2 extends Pick<ErasureRepo, "scanUnfinished"> {
  intake(locator: ErasureLocator, phases: readonly ErasurePhase[]): Promise<LedgerV2 | null>
  read(locator: ErasureLocator): Promise<LedgerV2 | null>
  checkpoint(locator: ErasureLocator, expectedRevision: number,
    step: ErasureStep, outcome: StepOutcome, atMs: number): Promise<LedgerV2 | null>
  upgrade(locator: ErasureLocator, expectedV1Revision: number): Promise<LedgerV2 | null>
}
```

Atomically block processing and freeze nonempty groups with unique phase IDs and globally unique participant IDs, exact versions and waiting states. Replays retain that plan. Under the lock reread and attempt only the first incomplete step. No later phase starts until all earlier steps complete. Checkpoint by schema, locator, revision and next step. Increment attempts and write revision on every outcome. Final success writes one immutable ordered receipt in the same transaction.

**Rejected alternatives and failure behavior.** Logs cannot drive recovery and overloading v1 corrupts its cursor. Back off on pending. Missing versions and exceptions record failed and require explicit authorized retry. Keep processing blocked, redact outcomes and hide foreign requests. On conflict reload. Owners atomically deduplicate effects by `JSON.stringify([scope, requestId, step.id, step.version])` outside the ledger transaction. Reconcile uncertain remote outcomes before replay.

Deploy readers first and fence v1 writers. Under lock convert by compare-and-swap to one legacy phase preserving locator, block, revision, versions and receipt. Mark the completed prefix with one known attempt each and remaining steps waiting with zero recorded attempts. Reject inconsistent prefixes or receipts. Never downgrade.

**Tests.** Upgrade initial, partial and terminal records twice. Race resumes, repeat pending, remove an adapter and retry explicitly. Crash after the owning store commits and reopen both stores. Verify one effect, durable attempts, phase order, scoped scans and one receipt.

## Second consumer 11 · Foreground supervision

A fast child can exit before a listener attaches.<br>
The leader can exit while descendants hold pipes, and a recycled PID can identify an unrelated process.

**Evidence.** `packages/sidecar/src/supervision/supervisor-node.ts:115` separates pipes with optional IPC and `packages/sidecar/src/supervision/supervisor-node.ts:150` forwards future events. `packages/sidecar/src/supervision/child-exit-signal.ts:23` already replays exits. #158 (`ab0834d49`) adds synchronous launchChild at `packages/platform/src/process/launch.ts:154` and releases group registration on settlement at `packages/platform/src/process/launch.ts:168`.

**Decision.** Add a synchronous foreground mode to the same `@jini-ai/platform/process` launcher and registry. For this mode retain registration through cleanup. Keep existing background behavior. Hosts supply absolute executable, controlled cwd, allowlisted environment, separate output sinks, IPC choice, parent-death strategy and bounded grace and kill waits.

```ts
type ForegroundExit =
  | { kind: "spawn-error"; code: string }
  | { kind: "exit"; code: number | null; signal: NodeJS.Signals | null }
type TreeResult = "empty" | "unverified" | "timeout"
interface ForegroundHandle {
  readonly pid: number | undefined
  readonly exited: Promise<Readonly<ForegroundExit>>
  readonly closed: Promise<TreeResult>
  onExit(listener: (value: Readonly<ForegroundExit>) => void): () => void
  stop(): Promise<TreeResult>
  send?(message: string): Promise<void>
}
```

Attach error, exit, close and drain handlers before returning. Freeze the first spawn failure or leader exit, deliver once per subscription and replay synchronously to late listeners. Isolate listener errors and make unsubscribe idempotent. IPC failure cannot synthesize exit. Stop, natural exit, registry drain and parent loss share one cleanup and the same closed promise. Use the platform watchdog on a dedicated lifetime channel for cooperative children or a supervising wrapper for opaque executables.

**Rejected alternatives and failure behavior.** A second registry could double-signal. PID snapshots cannot establish ownership. Require a private POSIX group and a launcher-controlled anchor with launch-specific OS identity that keeps group identity stable through signaling. Verify before TERM and again before KILL after grace. Never signal the parent group or an ambiguous target. Loss of proof returns unverified. Confirm group absence independently and drain pipes before reporting empty. Bound both waits and report timeout for survivors or stuck pipes. Reject unsupported containment before spawn, including requests to contain descendants that can leave the group and Windows until native Job Object support exists.

**Tests.** Cover immediate failure, exit before subscription, repeated stop during shutdown, IPC failure and independent output drains. Run a TERM-resistant grandchild and kill its parent on POSIX. Exercise identity reuse, permission loss, anchor loss and stuck pipes. Assert one exit, no speculative signal and no false empty.

## Second consumer 15 · Per-CLI stream parity

A passing byte counter does not prove that a CLI launch uses the intended limit.<br>
Arguments, negotiated session options and resumed defaults can diverge from the local parser.

**Evidence.** `packages/agent-runtime/src/core/bounded-line-stream.ts:2` sets the character fallback. #201 (`e4567007d`, change `f463f21d0`) already accepts both byte budgets at `packages/agent-runtime/src/core/bounded-line-stream.ts:40`. `packages/agent-runtime/src/registry.ts:50` enumerates AGENT_DEFS. `packages/agent-runtime/src/defs/codebuddy/index.ts:67` declares capability flags and `packages/agent-runtime/src/agent-protocol/acp/session.ts:139` describes session negotiation.

**Decision.** Keep #201's framer. In `@jini-ai/agent-runtime/stream-line-limit` resolve one immutable plan per launch and require an independent parity fixture for every registered CLI. Hosts supply policy ceilings, defaults, authenticated session storage and trusted executable/version probes. Adapter definitions declare a BudgetRoute for each field, including explicit local enforcement.

```ts
type StreamBudget = Readonly<{ maxLineBytes?: number; maxTotalBytes?: number }>
type BudgetRoute = { kind: "local" } | { kind: "argv"; flag: string }
  | { kind: "acp"; configId: string }
interface BudgetPlan {
  readonly effective: StreamBudget
  readonly argv: readonly string[]
  readonly acp: readonly { configId: string; value: string }[]
  readonly localOnly: readonly (keyof StreamBudget)[]
}
```

Resolve each field from override, saved default, then host default, bounded by the ceiling (also used alone). Zero is literal. Reject unsafe, fractional or negative values. Omission preserves legacy behavior. Save only explicit default edits with revision checks keyed by scope, principal, agent and session. Never persist run overrides or reuse old capability evidence.

**Rejected alternatives and failure behavior.** Universal flags break unsupported versions. Native-only settings leave local buffering exposed. Install local limits before output. Emit one flag/value pair only for confirmed byte semantics. Reject conflicting raw flags. On ACP new/load/resume verify advertised IDs and exact decimal acknowledgements before prompting. Unknown support stays local unless native enforcement is mandatory, in which case refuse. Close on partial writes, rejection or timeout without prompting or saving.

**Tests.** Assert exact set equality between fixture IDs and AGENT_DEFS with no duplicates. For each definition compare independently expected values to actual parser options and captured final argv or ACP traffic, including absence on local-only routes. Exercise supported and stale probes, new and resumed sessions, conflicting defaults, zero, omitted and clamped budgets. Feed split UTF-8 scalars and CRLF at and above the boundary. Verify line recovery after LF and one terminal cumulative overflow including discarded bytes. Preserve #184's completed effects and redacted exit reason.

## Implementation order

Read top to bottom within each chain. Independent chains can run concurrently. Dependencies on open PRs mean the cited behavior must be available and verified on the target base. Reuse landed work. Each estimate includes adjacent tests and package typecheck. Repeat per host, store or CLI where indicated.

| Job | Hours | Deliverable | Depends on |
| --- | ---: | --- | --- |
| H1 | 2 | Map one host's trusted profile and compare legacy CLI output | #214 |
| H2 | 1 | Enable wrapper after identical fixture results | H1 |
| C1 | 2 | Lift reader/opt-out declaration and registration checks | Host freshness rule, #215 core |
| C2 | 3 | Bind acceptance, retirement and atomic revision checks in one journal adapter | C1, #215 journal |
| C3 | 2 | Exercise registry, MCP and undo through the same gate | C2, #184 scoped dispatch |
| B1 | 2 | Validate control frames and capability negotiation | None |
| B2 | 3 | Implement peer inventory and lease enforcement per companion | B1 |
| B3 | 2 | Bind and switch live views with teardown | B2, #184 inventory, C3 if reversible |
| O1 | 3 | Complete #217 O2 epoch enforcement and reject legacy writes per store | #217 evidence types and fence |
| O2 | 2 | Verify historical evidence per source and test blocked grants | O1 |
| O3 | 3 | Add dual readers, fenced reseal and callback path behind disabled rollout | O2 |
| O4 | 3 | Fence refresh and recovery, verify guarded wire behavior and gate activation | O3, #216 T4, writer drain |
| E1 | 2 | Define v2 validation and conversion fixtures | None |
| E2 | 3 | Implement atomic intake, checkpoints and upgrade per ledger store | E1 |
| E3 | 2 | Enforce phase barriers, retries and terminal receipt | E2 |
| E4 | 2 | Verify crash recovery per owner and migrate after v1 writer drain | E3, O1 for grant erasure |
| F1 | 2 | Extend registry lifetime and reconcile parent watchdog | #158, #163 callback |
| F2 | 3 | Verify POSIX ownership and safe escalation with a controlled anchor | F1 |
| F3 | 2 | Expose replayable handle and verify sidecar teardown | F2 |
| S1 | 2 | Resolve immutable plans and session revisions | #201 byte budgets |
| S2 | 2 | Declare and probe routes per CLI with independent expectations | S1 |
| S3 | 3 | Verify ACP negotiation and resume acknowledgements | S1, #184 session behavior |
| S4 | 2 | Bind parser and defaults at launch and enforce registry-wide parity | All S2 adapters, S3 |

Publish capability rows and API baselines only with actual exports. This design introduces none.
