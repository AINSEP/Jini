# Jini — Directory Guide (agent entry point)

## Talking to the owner — attention only, no play-by-play (standing rule)

The owner does not want progress narration. Send a message to the owner only when one of these is true:
- **It needs their action:** an approval, a sign-in, a permission prompt, a merge or publish they must OK.
- **It needs their decision or opinion:** a choice that is theirs to make (licence, pricing, scope, product behaviour).
- **Something is on fire:** main or a release is broken, data is at risk, a security problem, or work is blocked with no way forward.

Otherwise stay quiet: no per-commit, per-CI-run or per-heartbeat updates, no "still running", no relaying routine peer reports. Keep the ledger, commit messages and handoff files as the record instead. When something does need them, lead with what you need from them, in a line or two.

## Shared bugs, mistakes, learnings and 5 Whys (`ADS-memory/shared-lessons/`, private)
`ADS-memory/shared-lessons/` is excluded from this repo's git via `.git/info/exclude` and is its own **private** repo (`agent-lessons-private`): never `git add -f` it or copy its contents into tracked or public files. It holds the tracker every app built on Jini reports into, and this repo's agents own triage and Jini-layer fixes. Read `ADS-memory/shared-lessons/README.md` for the format and the steward role.
- **The tracker is the only store.** The old markdown files (`inbox.md`, `gotchas.md`, `agent-mistakes.md`, `ignored-errors.md`, `bugs.md`, `todos.md`, `notes.md`) are retired; don't recreate them. Tables: `bug`, `todo`, `note`, `agent_mistake`, `learning` (owner rules, safeguards, gotchas, workarounds). CLI: `ADS-memory/shared-lessons/tools/tracker` (`tools/tracker` with no arguments prints help; `columns <type>` lists the fields).
- Before debugging a CI, Codex, Jini-package, packaging or database problem, search first: `tools/tracker search "<error text>"` (add `--type learning` for gotchas and workarounds).
- Log a new bug with `tools/tracker add bug --app <app> --title … --summary … --actual … --check_in_other_apps '[…]'`; a workaround or silenced error as `add learning --kind workaround --lesson "…"`; an agent mistake as `add agent_mistake --agent <session> --asked "…" --did "…"`. Apps: `tovu`, `open-marketing`, `sanaa`, `jenzi`, `difm`, `jini`. Per-app work owed: `tools/tracker pending --app <app>`; record a check with `tools/tracker check bug#N --app <app> --state <unchecked|affected|not_affected|unverified|fixed>`.
- Root-cause every AI-test failure, repeat bug or cross-app bug with 5 Whys (`ADS-memory/shared-lessons/ai-app-template.md` §12b). Fix commits carry a `Root: …` line.
- **Every bug you fix gets its root cause and fix saved in the tracker, in the same session, before you call it done (owner rule, 2026-12-24).** Fill in `root_cause` (why it happened, not the symptom), `fix` (what changed, with the commit or PR) and `verified_how`. Add `five_whys` when the cause was not obvious, the bug came back, or other apps could have it. If the bug has no row yet, add one. Test failures that are not product defects are not bug rows.
- The database is stored as per-table SQL in `db/`; `bugs.sqlite` is a local build: run `tools/tracker rebuild` after a fresh clone (otherwise the CLI opens an empty database). Writes sync to the private repo automatically; `tools/tracker sync` forces it. Never put a secret in a row: store where it is kept.

- Put throwaway clones in the session scratchpad or a gitignored scratch folder. Delete them when the job ends and run the shared cleanup script weekly. Preview the cleanup and import relevant notes into the bug catalog before applying it. See [the cleanup commands](scripts/README.md#local-artifact-cleanup).

> **MANDATORY STARTUP — do this before anything else (blocking):**
> 1. Read **`AI-Dev-Shop/AGENTS.md`** and activate the AI Dev Shop multi-agent pipeline. It defines the agents, skills, and delivery workflow used to build this repo — do not proceed without loading it.
> 2. Then read **`ADS-memory/reports/jini-port/START-HERE.md`** and **`ADS-memory/reports/jini-port/extraction-plan.md`** for the locked architecture and the task list.
> 3. Before searching for code or planning any feature, use **[Codebase search](#codebase-search--query-the-indexes-first-default-alongside-rg)** below — query the local indexes first, not just `rg`.
> 4. Spin up the **[`sidekick` helper agent](#sidekick--the-sonnet-5-helper-agent)** and keep it available for the session. See below for what to hand it.
> Skipping step 1 is a blocker: the pipeline, personas, and skills that do the work live there.

> **⚠️ PORT STATUS — how much is actually left (read before trusting "done"):**
> Jini is **early, not near-complete.** The `@jini-ai/*` list below is real, tested
> code — but it is a set of *fragments*, and **there is no runnable daemon.** The
> entire backend service spine (`server.ts`, `cli.ts` bootstrap, `routes/`,
> `mcp.ts`, `start-chat-run.ts`, `db.ts` schema, `plugins/` host) — **~49K lines** —
> is **absent**. `@jini-ai/server`'s `createLocalNodeDaemon` assembly now **does
> exist** (`packages/server/src/create-local-node-daemon.ts`, ~840 lines) — it
> assembles the daemon's pieces, but the backend service spine above is still the
> load-bearing gap it would sit in front of. Measured 2026-07-18: **~73.5K lines ported** (of which ~15K frontend is
> *unaudited*), **~93K generic still to port** (the ~49K backend spine is the
> load-bearing gap), and **~364K of OD is *product*** that must stay out of the
> neutral engine. **Do not read the package list below as "the engine is mostly
> built."** Full breakdown: **`ADS-memory/reports/od-port-status-2026-07-18.md`**
> and `ADS-memory/reports/daemon-full-gap-map-2026-07-18.md`.

**Read `ADS-memory/reports/jini-port/START-HERE.md` first**, then `ADS-memory/reports/jini-port/extraction-plan.md`. Those hold the locked architecture, the reasoning (every debate transcript), and the dependency-ordered task list. This file is the map; those are the authority.

## `sidekick` — the Sonnet 5 helper agent

Definition: **`.claude/agents/sidekick.md`** (`model: sonnet`). Spin one up at the start of
each session with the Agent tool (`subagent_type: "sidekick"`) and keep it available —
continue the same instance with `SendMessage` rather than spawning a fresh one per errand,
so it keeps its context.

**It exists to absorb the well-specified, low-judgment work** so the primary (Opus) session
stays on architecture and correctness:

- **Playwright** — screenshots, a11y/DOM snapshots, click-through verification, console +
  network capture against the running playground. This is its main job.
- **Mechanical code** — apply an already-decided pattern, wire a designed prop through,
  add test cases in an existing file's style, scaffold fixtures.
- **Run and report**: `pnpm guard`, `pnpm lint:ox`, tsrs scoped to one package, and single test files; paste real output. Never tsc, whole-repo checks or builds locally: suites, builds and the whole-repo type check run in cloud CI.
- **Chores** — start the playground services, probe health endpoints, grep logs, confirm a
  symbol at a cited line.

**Do not hand it**: architecture or protocol design, security/permissions judgment, anything
that would relitigate a locked decision in `ADS-memory/reports/jini-port/extraction-plan.md`, or
deletions it did not author. It is instructed to stop and report a blocker instead.

It is **not** a reserved AI Dev Shop pipeline agent — it labels itself `Sidekick(Assist):`
and needs no persona-file bootstrap. Reserved names (`Programmer`, `QA/E2E`, …) still go
through the delegated-agent bootstrap in `AI-Dev-Shop/AGENTS.md`.

## `honest-testing` — the anti-cheating guard rail

Definition: **`.claude/skills/honest-testing/SKILL.md`**. Load it whenever the task is "add
tests", "get to 100%", "close the coverage gap", or reviewing someone else's test diff.

It exists because every cheap way to raise a coverage number also destroys that number's meaning,
and most of those ways look like tidying in a diff: an `ignore` comment, a widened `exclude` list,
a lowered threshold, a `toBe` softened to `toBeDefined`, a branch deleted rather than covered, a
capability dropped because it was awkward to reach.

The rule it encodes: **coverage rises because more behavior is verified — never because less code
is measured, less is asserted, or less is done.** A genuinely unreachable branch gets *refactored
away* with a comment naming what guarantees it, not fake-tested. An honest 99.7% with an
explanation beats a 100% someone later discovers was hollow.

It matters most when delegating: a subagent told "make this 100%" will do exactly that, by
whatever route. The skill lists what to put in the dispatch prompt (the banned moves, the
before/after **test count** so deletions cannot hide) and what to check in the returned diff.

### Context budget and sidekick restarts

A sidekick fills its context fast (a11y snapshots, test logs, wide greps), so it tracks a
weighted tool-call budget and keeps its own incremental ledger at
**`ADS-memory/.local-artifacts/handoff/sidekick/<slug>.md`** — refreshed after every step,
not just at the end, so a dead run is never a total loss.

Coordinator side of that contract:

- **Pass a task slug in the dispatch prompt** (`slug: baseline-capture`). Without one the
  sidekick derives its own and reports it — you then have to read it back out of the reply.
- When a report leads with **`HANDOFF NEEDED`**, do not re-dispatch the original prompt.
  Spin up a fresh sidekick and point it at the ledger path, telling it to read the ledger
  first, re-verify the "Live state" section, and resume at the named step.
- A sidekick only ever writes its own `sidekick/<slug>.md`. These are scratch artifacts
  under `.local-artifacts/`, not retained reports.

Its `tools:` list names the Playwright MCP tools explicitly
(`mcp__plugin_playwright_playwright__browser_*`). If the Playwright plugin is renamed or
removed, those entries go dead silently — re-check the list rather than assuming the agent
lost the ability.

## Codebase search — query the indexes FIRST (default, alongside `rg`)

Before writing anything new, check [CAPABILITIES.md](CAPABILITIES.md) for reusable capabilities and search [CAPABILITIES-INDEX.md](CAPABILITIES-INDEX.md) for additional entry points.

A PR that adds or removes an export subpath must update CAPABILITIES.md and CAPABILITIES-INDEX.md in the same PR (the guard enforces this).

Before searching for code, planning a feature, or resolving "does this already exist?", **query the three local indexes below**. They are 100% local, need no API key, and cost nothing to read. Skipping them is how already-shipped code gets rebuilt — this exact failure happened on 2026-07-24 (a parallel tool-execution path was designed before noticing `packages/daemon/src/delegated-tool-bridge.ts` + `packages/mcp/src/bin/serve.ts` already implemented it end-to-end).

**Order: `codebase-memory-mcp` → Graphify → understand-anything → `rg`.**

| index | answers | entry point |
|---|---|---|
| **codebase-memory-mcp**<br>61.9K nodes / 153K edges | *does X exist, where exactly, what calls it, trace the chain* — BM25 search + multi-hop, returns **exact line ranges** | `HOME=ADS-memory/.local-artifacts/codebase-memory-mcp-home AI-Dev-Shop/integrations/codebase-memory-mcp/bin/codebase-memory-mcp cli search_graph '{"project":"Users-la-Programming-Jini","query":"…","limit":8}'`<br>The `project` arg is **required** and is the repo's absolute path slugified — if the repo ever moves, run `cli list_projects '{}'`, re-index, and `cli delete_project` the stale entry.<br>Also: `trace_path`, `query_graph`, `get_architecture`, `search_code`, `index_status`, `detect_changes` |
| **Graphify**<br>12.8K nodes / 24.8K links, 831 communities | whole-repo dependency paths, community/cluster structure | read `ADS-memory/reports/graphify-out/graph.json` + `GRAPH_REPORT.md`<br>rebuild: `GRAPHIFY_OUT=<abs>/ADS-memory/reports/graphify-out graphify update <abs>/packages` |
| **understand-anything**<br>2.5K nodes / 5.8K edges | *what is this for, what invariant does it hold, which layer* — summaries, contract/port nodes, 10 layers, 13-step tour | read `.understand-anything/knowledge-graph.json` |
| **`rg`** | literal strings; always fresh, zero staleness risk | fallback + cross-check |

The first two are deterministic (AST-derived — they cannot fabricate). `understand-anything` is LLM-authored: its **summaries and invariants** are the value ("the sole tool-invocation boundary…"), but cross-check any **structural** claim against the other two.

**Staleness:** each index records the commit it was built at — `.codebase-memory/artifact.json`, `ADS-memory/reports/graphify-out/manifest.json` (per-file `mtime`/`ast_hash`), `.understand-anything/meta.json`. Re-index after significant change; `detect_changes` and the graphify manifest make drift detectable rather than silent. Validators/installers: `AI-Dev-Shop/harness-engineering/validators/check_{codebase_memory,graphify}_capability.sh`; registry + storage policy in `AI-Dev-Shop/integrations/backends.manifest.json`.

## What Jini is

A general-purpose, reusable, headless, agent-drivable engine extracted from Open Design (OD). OD is one consumer of many; the engine core has **no OD tilt**. Consumers (OD, Open-Marketing, Tovu-Runner, Zana) live in their own repos and consume published `@jini-ai/*` packages.

## Layout

- `packages/*` — **the engine** (`@jini-ai/*`), product-neutral. Current: `protocol, core, daemon, agent-runtime, sqlite, http-kit, cli, platform, sidecar, server, chat-core, chat-react, renderers-react, ui, artifacts, deploy, registry, memory, media, capability-providers, desktop-host, observability, diagnostics (deprecated; forwards to observability), mcp, connectors, agentic, composio, computer-use`. (`http` was renamed to `http-kit` and `node-host` to `server` on 2026-07-29 — the two names were easy to confuse since both packages' own `jini.domain` metadata was literally `"server"`; `server` (ex-`node-host`) is the one assembled preset that actually opens a listener, `http-kit` (ex-`http`) is the underlying toolkit of composable Express route-registrars a host mounts onto its own app. Two other names were stale in this list until 2026-07-28: `agui`, folded into `packages/agentic/src/gen-ui/` on 2026-07-26 — see `packages/agentic/source-map.md`'s "Folded from `@jini/agui`" section — and `metatool`, removed from the engine package set in `27410e8e1`. A third, `a2ui`, existed as its own package only briefly the same day before folding into `packages/agentic/src/a2ui/` — see that same source-map's "Folded from `@jini-ai/a2ui`" section. All three may still linger in older working copies as untracked, gitignored `dist`/`node_modules` leftovers; `pnpm guard` flags such a directory as "missing package.json", so delete the leftover rather than hunting a phantom package.) The physical layout stays flat; each `package.json` carries canonical `jini` domain/kind/runtime metadata documented in `packages/README.md` and enforced by `pnpm guard`. `protocol, core, daemon, agent-runtime, platform, sidecar, chat-core, deploy, registry, memory, media, capability-providers, desktop-host` have real implementations (`daemon`: `RunLifecycle`/`EventLog`/`ToolExecutor`; `agent-runtime`: both the `agent-protocol/` ACP+pi-rpc transport AND the `runtimes/` registry/detection/defs/stream-parsers are now ported — see `packages/agent-runtime/source-map.md`'s "Barrel merge" section); the rest are stubs pending extraction. `ui` (renamed from `components` 2026-07-16 — see `packages/ui/README.md`) holds generic, non-chat, non-OD-branded UI: primitives, feature-shaped domains, and their hooks/providers/ports — not just flat components. There is no locked/incubating package-admission gate anymore — removed 2026-07-28; `UNLOCKED.md` is a historical record only. See each package's `source-map.md` for what it implements and what's deferred/skipped.
- `packages/canvas/` — the opt-in sketch, annotation and interactive HTML editor surfaces. Stock browser engines and their stylesheet imports live behind adapter subpaths.
- `foundry/` — **untracked local workshop**, entirely gitignored (`/foundry/`). It holds the AI dev control-plane's executable half and, historically, the Open Design vendored dumps. Nothing in a fresh clone. Do not put anything here that another agent is expected to read.
- `foundry/automation/` — the AI dev control-plane's executable half (separate concern from the engine; never imported by `@jini-ai/*`). `project-runner/` (the execution runtime to build — minimal SQLite ledger first) lives here. It is no longer a pnpm workspace member (dropped 2026-08-05) since it is untracked; it carries its own `node_modules` and still builds in place.
- `foundry/integrations/` — empty since 2026-08-04. The OD adapter dump that lived at `open-design/` (39MB of `od-web-src.orig/`, `components-original/`, `i18n/locales/`) was deleted; it is recoverable from git history at `96f0a5c8^`, and the pre-extraction OD trunk is bundled at `../jini-backups/integrated-478a8557.bundle`. **For any question about OD's real current structure, read `/Users/la/Desktop/Programming/OSS-Repos/open-design`** — a real, full clone (both `origin=nexu-io/open-design` and `fork=leonaburime-ucla/open-design` remotes), never a snapshot. That clone already has `AI-Dev-Shop/integrations/graphify/`'s output computed against it (`graphify-out/GRAPH_REPORT.md`, `graph.json`) and is indexed in `AI-Dev-Shop/integrations/codebase-memory-mcp/` — query those before re-deriving structure from scratch.
- `examples/` — the public place to browse and run Jini consumers: `reference-web/` is the Vite host, `reference-desktop/` is its Electron shell, `sample-projects/` contains disposable workspaces, and `minimal-host/` imports ONLY `@jini-ai/*` as the neutrality CI gate.
- `AI-Dev-Shop/` — the declarative pipeline toolkit (vendored, agents/skills/routing), read-only during normal feature work.
- `ADS-memory/` — durable decisions/specs/reports (project-owned workspace, sibling to `AI-Dev-Shop/`).
- `ADS-memory/reports/jini-port/` — all architecture docs, recon, and debate transcripts from the 2026-07-16 design session. **This is the locked architecture authority** (`START-HERE.md`, `extraction-plan.md`). It lived at `foundry/docs/jini-port/` until 2026-08-05 and was untracked for two days as collateral of the foundry untracking — which is how a code review came to cite a plan that was not in the repo. It is tracked now; keep it that way.
- `scripts/` — `guard.ts`, `check-engine-boundaries.ts`, `check-protocol-purity.ts`.

## Plugin and feature availability

Plugins and their tools are available without product-specific admission lists. Features default on. Require an approval card before spending, posting, sending, or deleting. Obtain consent before analytics or cookies. Keep secrets and credentials private.

Keep authentication on owner and admin API routes, owner credentials out of agent child processes, path traversal and symlink checks, SSRF and private-network checks, redaction, and shell sandboxing. Ignore unknown manifest keys. Give hosts configurable limits with generous defaults for reading user data.

## Hard boundaries (enforced by scripts/guard.ts)

- `packages/@jini-ai/**` MUST NOT import `foundry/**`, `examples/**`, or `AI-Dev-Shop/**`.
- `@jini-ai/protocol` MUST NOT import any OD DTO (downward-only edge).
- No product-identity strings (`Open Design`, `OD_`, `--od-stamp`, `/tmp/open-design`) in `packages/@jini-ai/**`.
- `foundry/automation/**` MUST NOT share domain types with the engine (vocabulary firewall: engine {Run, Agent, Tool} vs automation {PipelineRun, WorkItem, JobAttempt, Persona}). It MAY consume `@jini-ai/agent-runtime` only as a pinned leaf subprocess library.
- **Platform and provider variants are optional subpaths, never separate packages (owner hard rule, 2026-12-19).** One capability = one package. Its per-platform or per-provider adapters ship as optional subpath exports of that package (`@jini-ai/voice/ios`, `/android`, `/macos`, `/windows`, `/whisper`), with each variant's heavy dependencies as optional `peerDependencies`, and a root entry that imports none of them. A host imports only the variant it needs. Never create `@jini-ai/<pkg>-<platform>` packages, and never publish one: a design note or debate transcript saying otherwise does not override this. (Voice was wrongly split into five packages on 12-19 and published; they were unpublished and folded back.)

## Agent approvals and settings

Spend, post, send and delete still present an approval card and normally wait for the owner. A host can enable `allowAgentSelfApproval` for isolated tests so the agent can discover and answer its own pending cards. The default is off. An agent reply to an owner approval then fails with `ALLOW_AGENT_SELF_APPROVAL_DISABLED`. Record whether the agent or the human answered each card.

Agents can read and change non-secret local-access, login and authentication settings through Jini's normal settings and tools, subject to their assigned permissions and any configured approval. Keep raw credentials and secrets out of all model-visible inputs and results. See [DR-004](docs/decisions/DR-004-human-surfaces-model-results.md).

## Commands

```
pnpm install
pnpm guard                                    # boundary + neutrality checks
pnpm lint:ox                                  # oxlint (fast, native)
cd packages/<pkg> && pnpm exec tsrs -p tsconfig.json --noEmit   # tsrs: Rust type checker, ONE package
```

### NEVER run the regular TypeScript compiler on the Mac (owner rule, 2026-12-14)

This repo uses **tsrs**, not `tsc`, for type checks and builds, in CI and on a developer's machine. The exceptions are the `build` scripts of `admin`, `user-management`, `chat` and `observability`: tsrs would change their published declarations. Locally, run no `tsc` in any form (`npx tsc`, `pnpm exec tsc`, `vue-tsc`), no `pnpm typecheck` / `pnpm -r typecheck`, no `pnpm -r build`, and no package `build` script. For type and lint checks, use **tsrs** and **oxlint**, scoped to one package. Whole-repo type checks, builds and package test suites run in **cloud CI**: push and read the result. A subagent's local `tsc` drove the owner's Mac to a load average of 86 on 8 cores. A user-level hook blocks these commands. Don't route around it, and put this rule in every subagent or Codex dispatch prompt.

History of the report-only script that `pnpm typecheck` replaced. It runs tsrs (Rust TypeScript checker) over every workspace package that declares a `typecheck` script, using that package's own tsconfig.json. Runs alongside `pnpm typecheck` (tsc); replaces nothing. Why it only reported: tsrs 7.1.0-beta reports diagnostics tsc does not (e.g. TS7031 in test files, TS2304/TS2591 for node globals), so the default run is report-only. Pass --strict to fail on any diagnostic. Neither limit applies to 7.1.0-rc.4, so the checks now fail on any diagnostic.

## CI runs every check (hard rule)

A CI run must report every failure at once; fixing one failure per run wastes hours. In every workflow: `if: ${{ !cancelled() }}` on each check step, `fail-fast: false` on matrices, no `--bail`, `pnpm -r --no-bail`, no `&&` chains between checks. The job still ends red. Publish, deploy and release steps are the exception: they run only when everything passed. The same applies to local or cloud test jobs: run everything, collect all failures, then fix them together.

## Cloud dispatch — standing rules

Applies to every unattended run launched against this repository: `RemoteTrigger`, scheduled routines, any agent working with no human watching. Every rule here has already cost a real run.

**1. Set up before reading a single source file.** `dist/` is gitignored, so a fresh clone has **no build output** and every `@jini-ai/*` import resolves to nothing. Run `pnpm install && pnpm -r build` first. *(This applies to cloud runners only. Never run it on the owner's Mac; see "NEVER run the regular TypeScript compiler" above.)* Host repos (Tovu, Tovu-Runner, Zana) declare their deps as `file:../Jini/packages/*`, so when one is mounted alongside, this checkout must be named **exactly** `Jini`. Then record a **green baseline on the unmodified tree**, so a setup failure is never mistaken for your own breakage.

**2. Commit and push every 5–10 minutes, or per package/logical unit — whichever comes first.** Never batch a job into one commit at the end. `wip:` prefixes are fine; history can be squashed, lost work cannot be recovered. Two reasons:
- **Partial work must survive.** 300 of 523 edits committed beats 523 edited and lost.
- **Your commits are the only telemetry.** The trigger API exposes no transcript or session URL. From outside, an agent that has not pushed in 15 minutes is indistinguishable from a dead one.

**3. Never gate a commit on tests passing.** Commit the work, *then* verify, *then* commit fixes. Report failures honestly rather than withholding work. A de-branding sweep dispatched 2026-08-03 required green-before-commit and omitted the setup step above; it ran 65+ minutes and pushed nothing.

**4. Always `git pull --rebase` immediately before pushing. Never force-push.** A human may be committing to the same branch concurrently — this one moved four times in an hour on 2026-08-03. If a rebase will not resolve cleanly, push to a named fallback branch and say so prominently in the report.

**5. Report every pushed SHA and the branch.** Not "done" — the actual commits, so the work can be found. Confirm the push succeeded; do not trust "I'm finished."

Per-package tests run as `npm --prefix packages/<pkg> run test`. A root-level `npx vitest` has no jsdom and fails DOM tests misleadingly.

## Provenance

Apache-2.0 (inherited from OD). See `NOTICE` and the per-package `source-map.md` provenance ledgers. Live ledgers: devops, platform, integrations, commerce, plugins. The others (cited in comments as "the archived provenance ledger" or as `<commit>^:<path>/source-map.md`) were deleted: most in 070311a07, devops/server/sqlite in 3bdace890 (devops since re-added), a2ui in 3f2370766, http in 5bd5e6b3d, deploy in f0a771d88; each citation names its own commit. Read one with `git show <commit>^:packages/<pkg>/source-map.md`. Backups of the pre-extraction `integrated` OD trunk are in `../jini-backups/`.
