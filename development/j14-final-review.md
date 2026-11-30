# J14: August sweep evidence in the final review

Status: **PARTIAL — review tooling ready for cloud execution; no new runtime evidence.**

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
| Untested executor wrappers | `packages/daemon/src/agent-executor.ts:10` now forwards to split modules; `packages/daemon/src/agent-executor/__tests__/launch-characterization.test.ts` and `strategy-dispatch.test.ts` exercise the current composition. | Map the old phase list to present responsibilities and review sequencing/failure witnesses in the final sample. Do not add tests for obsolete wrapper names. |
| No live ACP smoke | `examples/minimal-host/src/acp-fixture.test.ts:14` now drives a Node subprocess through the executor, checks a permission exchange, completion and emitted payloads. | Execute in cloud. This fixture does not prove compatibility with installed vendor ACP/pi CLIs. |
| Old green/red counts | `todo.md:89` records historical suite counts and known failures. | Capture fresh revision, setup, commands, exit codes and outputs. Historical counts are not current baselines. |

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

Then run the scoped review command, save its JSON with the resolved revisions,
and attach the human dispositions to the final review sample. Separately run the
existing tarball and minimal-host suites after the normal fresh cloud build, and
refresh lint/guard/package-test baselines without importing August pass counts.
