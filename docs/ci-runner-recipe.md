# CI runner recipe for Jini apps

For an app with 135 isolated scenarios and a 33-minute serial web run, four
balanced web shards have a starting budget of about 8¼ minutes each before
setup. Start desktop at the same time. Measure the slowest shard on each
platform, including boot and retries, before adding runners.

Jini [CI lines 34–50](../.github/workflows/ci.yml#L34-L50) define the push,
PR and cancellation policy. [CI lines 109–115](../.github/workflows/ci.yml#L109-L115)
show how to take the base SHA from the event. [Nightly lines 3–47](../.github/workflows/nightly.yml#L3-L47)
run four independent shards alongside other suites and let every shard finish.
Jini's [partition](../scripts/workspace-test-shard.mjs#L1-L23) groups packages
by measured cost and sends new packages to shard 1. The example below adapts
these patterns to Playwright, adding PR test selection and a merged HTML report.

## Before copying

- Define Playwright projects named `web` and `desktop`. Configure their fixtures
  to launch the app, with fresh storage, ports and database per test. Pin
  Playwright and pnpm in the repo. This example uses Linux, Chromium, Xvfb and
  an app built with `pnpm build`. Install any additional desktop runtime in
  the build step.
- Keep test names and discovery order stable across machines. With
  `--fully-parallel`, Playwright splits individual tests across shards 1–4
  even when several scenarios share a file. Each shard runs one worker.
  Compare the merged full-run test IDs with an unsharded listing when adopting
  this split. Investigate missing or duplicate IDs.
- Set a **repository-wide cap** by assigning a dedicated pool of eight ephemeral
  runners with the label `app-e2e` exclusively to this repo. Each runner takes
  one job. Limit the pool to eight across all branches and workflows. Keep PR
  runners isolated from secrets and internal networks. The example also sets
  `max-parallel: 8` for the single shared matrix. That limit applies per run
  only. On GitHub-hosted runners, replace the label with `ubuntu-24.04` and
  budget for multiple concurrent PRs.
- On PRs, Playwright's `--only-changed` follows imports from the base commit.
  A browser may load app code outside that graph. The example falls back to
  the full suite for changes outside `e2e/`, including builds, dependencies
  and config. Extend this fallback to dynamic fixtures in your repo. Main,
  nightly and manual runs always execute all tests.

## Copy to .github/workflows/e2e.yml

```yaml
name: App E2E
on:
  pull_request:
  push:
    branches: [main]
  schedule:
    - cron: '17 3 * * *'
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: ${{ github.workflow }}-${{ github.head_ref || github.ref_name }}
  cancel-in-progress: true

jobs:
  e2e:
    runs-on: [self-hosted, linux, app-e2e]
    timeout-minutes: 45
    strategy:
      fail-fast: false
      max-parallel: 8
      matrix:
        shard: [1, 2, 3, 4]
        project: [web, desktop]
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm exec playwright install --with-deps chromium
      - run: pnpm build
      - name: Run isolated scenarios
        shell: bash
        env:
          BASE: ${{ github.event.pull_request.base.sha }}
          PROJECT: ${{ matrix.project }}
          SHARD: ${{ matrix.shard }}
          PLAYWRIGHT_BLOB_OUTPUT_NAME: report-${{ matrix.project }}-${{ matrix.shard }}.zip
        run: |
          selection=()
          if [[ -n "$BASE" ]] && git diff --quiet "$BASE" HEAD -- . ':(exclude)e2e/**'; then
            selection=(--only-changed="$BASE" --pass-with-no-tests)
          fi
          xvfb-run -a pnpm exec playwright test --project="$PROJECT" \
            --shard="$SHARD/4" --fully-parallel --workers=1 \
            --reporter=blob "${selection[@]}"
      - uses: actions/upload-artifact@v4
        if: ${{ !cancelled() }}
        with:
          name: blob-${{ matrix.project }}-${{ matrix.shard }}
          path: blob-report/*.zip
          retention-days: 7

  report:
    needs: e2e
    if: ${{ !cancelled() }}
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - uses: actions/download-artifact@v4
        with:
          pattern: blob-*
          path: blobs
          merge-multiple: true
      - run: pnpm exec playwright merge-reports --reporter html ./blobs
      - uses: actions/upload-artifact@v4
        with:
          name: e2e-html
          path: playwright-report/
          retention-days: 7
```

Require the matrix jobs in branch protection. The report runs after failures
so you can inspect all available shards. A PR can legitimately select zero
tests on a shard. Full runs still fail on an empty selection.
