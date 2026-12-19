# Contract decisions · 1219

Baseline `origin/main` at `911646178`. Paths are relative to the repository root. PR references describe unmerged work at the cited revisions. This report consolidates seven decisions from the gap lists against #212 (`41a1d601c`, `ADS-memory/reports/contracts-1219/`). Interfaces show proposed integration boundaries. Referenced types retain their owning package's semantics.

## DIFM 2 · Command approval and undo

“Current” can select a different record while someone considers approval.  
A retry through MCP can reach another executor and lose both the original selection and the undo history.

**Evidence.** `packages/core/src/tool-registry.ts:369` registers tools, `packages/mcp/src/server/command-surface.ts:69` dispatches and `packages/daemon/src/tool-executor.ts:76` holds pending confirmations. #215 (`bb8c3713e`) already defines Preview and Target in `packages/core/src/command-lifecycle.ts:4` and DurableCommandJournal at `packages/core/src/command-lifecycle.ts:179`.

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
