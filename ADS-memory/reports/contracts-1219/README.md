# Contracts deferred in #197 and #201

Planning record against `origin/main` at `d3b21496e`. Filenames pair the PR number with its item number because both lists contain item 11. Signatures describe proposed exports. Inline function signatures are declarations in the named entry point. Paths are repository-relative unless a neighboring file is specified. No package behavior changes here.

| Item | Decision |
| --- | --- |
| [197-2 · Commands](197-2.md) | Freeze target versions at approval and consume a host-held undo receipt once under fresh authorization. |
| [197-7 · Browser companion](197-7.md) | Keep installation discovery separate from authenticated inventory and bind each live session to an expiring run lease. |
| [197-11 · OAuth](197-11.md) | Seal verified issuance evidence under a writer fence shared with refresh and require reconnect if provenance is missing. |
| [197-14 · Host checks](197-14.md) | Run deterministic checks with a strict host-owned profile and keep repository policy in wrappers. |
| [201-9 · Subject erasure](201-9.md) | Use a v2 write revision and ordered phase barriers while preserving v1 replay keys and completed prefixes. |
| [201-10 · Credentialed HTTP](201-10.md) | Sign the exact bounded upload once and enforce redirect refusal and response caps at the pinned socket. |
| [201-11 · Foreground supervision](201-11.md) | Replay leader exit independently of verified group cleanup through one platform registry. |
| [201-15 · Stream parity](201-15.md) | Resolve one local byte budget and project it only onto verified CLI flags or negotiated ACP options. |

## Follow-up order

Read each row left to right. Rows can proceed independently subject to the listed integration points. Each ID maps to a file-level job in its decision. For open PRs reconcile the named behavior with the eventual base before touching shared files.

| Sequence | Integration point |
| --- | --- |
| H1 → H2 and H3 → H4 | H2 and H3 may run concurrently. Compare with existing `packages/devops/src/checks/complexity-debt.ts:13`, whose message identity differs from the script's function identity. |
| T1 → T2 → T3 → T4 | Reconcile #189 verification at T4. Keep envelope comparisons and anonymous probes on their own paths. |
| O1 → O2 → O3 → O4 | Enable migration only after O4 and writer exclusion. New strict HTTP bindings also need T4. |
| E1 → E2 → E3 → E4 | A participant erasing migrated grants must use O2's fence before enabling that participant. |
| C1 → C2 → C3 → C4 | Exercise #184 scoped native dispatch at C4. |
| B1 → B2 → B3 | Reconcile #184 session inventory at B3. If exposed as reversible commands, require C4 too. |
| F1 → F2 → F3 → F4 | Align #158 platform launcher and #163 parent-death callback at F1. Defer native Windows containment. |
| S1 → S2 and S3 → S4 → S5 | Start from #201 `f463f21d0` or equivalent. S2 and S3 may run concurrently. Reconcile #184 launch and ACP changes before S4. |

## Boundaries and verification

Follow the [locked extraction plan](../jini-port/extraction-plan.md) in sections 2, 7 and 12. Bind ports through typed tokens in host composition. Keep storage, policy and provider identities outside the kernel. Route authorized tool effects through ToolExecutor and project redacted lifecycle events from the canonical EventLog. Keep wire DTOs independent of products and Node adapters out of universal imports.

The [capability guide](../../../CAPABILITIES.md) and [export index](../../../CAPABILITIES-INDEX.md) describe published surfaces. Add rows and API baselines in the implementation jobs that actually expose these APIs. Each job includes its adjacent tests, package typecheck and the relevant acceptance cases. Keep compatibility fixtures active throughout migration.
