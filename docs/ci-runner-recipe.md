# CI runner recipe

One recipe for Jini and for apps built on it. Working examples here:
[`ci.yml`](../.github/workflows/ci.yml), [`nightly.yml`](../.github/workflows/nightly.yml) and
[`workspace-test-shard.mjs`](../scripts/workspace-test-shard.mjs).

## 1. One live run per branch

Run on `pull_request` and on pushes to `main`, not on pushes to every branch.

```yaml
concurrency:
  group: ${{ github.workflow }}-${{ github.head_ref || github.ref_name }}
  cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}
```

`head_ref || ref_name` puts a branch's push and PR runs in one group. Runs on `main` are never cancelled.

## 2. No CI on draft PRs

Add `ready_for_review` to the `pull_request` types and skip jobs on drafts:

```yaml
if: github.event_name != 'pull_request' || github.event.pull_request.draft == false
```

## 3. Changed tests on PRs, everything on main and nightly

A small planning job compares the PR with its base and outputs the test files and the shard list.
Select changed tests, their neighbours and the tests that import what changed. Fall back to the
full suite whenever the answer is uncertain:

- no base ref (release branch, tag, first push, forced push);
- a shared input changed (config, setup, fixtures, lockfile) or a path the planner does not know;
- a file was deleted or renamed, the change is large, or the dependency scan failed.

Test the planner itself and run that test in the planning job. Print the reason for its choice.
Never cache a passing verdict; caching build output is fine.

## 4. Shards

- Split by matrix with `fail-fast: false`, so one red shard does not hide the others' results.
- Let the plan choose the shard count: a few changed files need one runner, not eight.
- For test files, use the runner's `--shard=i/n`. For packages of uneven size, list the heavy ones
  per shard from measured times and let shard 1 take everything else, so a new package is never skipped.
- Give each job a `timeout-minutes`.

## 5. Cap simultaneous end-to-end runs

End-to-end jobs are the most expensive, so cap them per repository. `strategy.max-parallel` limits
the jobs of one run only. To limit across runs, give the job a fixed concurrency group:

```yaml
concurrency:
  group: e2e-slot-${{ matrix.slot }}   # one slot per run allowed at once
  cancel-in-progress: false
```

By default GitHub keeps one running and one waiting job per group, and a newer waiting job replaces
the older one. A replaced job reports as cancelled, so re-run it or use a required check that
notices. Run end-to-end tests on ready PRs or `main`, never on drafts.
