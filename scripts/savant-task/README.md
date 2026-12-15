# savant-task

Cloud runner for SubQ Savant coding jobs. OpenCode runs in GitHub Actions, never on the owner's Mac. The Mac only dispatches and watches (`cloud_dispatch.py`, kept locally under `ADS-memory/shared-lessons/tools/savant-night/`).

`.github/workflows/savant-task.yml` is a reusable workflow (`workflow_call`). It checks out the caller repo, runs `opencode run -m subq/subq-savant-1.4` with bash and edit allowed (webfetch and external_directory denied), commits any diff as `savant-bot` and pushes `branch` (no force). It never opens a PR and never edits `.github/`.

| input | meaning |
|---|---|
| `task_b64` | task spec, base64 UTF-8 (in `fix` mode: the CI failure log) |
| `title` | commit title, becomes `savant: <title>` |
| `base` | SHA or ref to start from (`new` mode) |
| `branch` | branch to push; `new` fails if it already exists on the remote, `fix` checks it out |
| `mode` | `new` or `fix` |
| `jini_ref` | Jini ref that provides `scripts/savant-task/prompt.py` (pin a SHA) |

Secret: `SUBQ_API_KEY` (required). Output: `changed` (`true` when a commit was pushed). Artifact `savant-task-<repo>-<run_id>` holds `summary.md`, `prompt.md` and the raw `opencode.jsonl`; the summary is also in the job summary.

A push made with `GITHUB_TOKEN` does not trigger CI. Open the PR with a user token (the dispatcher does); the `pull_request` event then runs CI normally.

Jini's own caller is `.github/workflows/savant-task-run.yml`.

## Caller template for the other repos

Add `.github/workflows/savant-task.yml` (it must exist on the default branch before `gh workflow run` can start it). Replace `<SHA>` with one Jini commit, used in both places. Reusable workflows from another private repo need AINSEP/Jini to allow access (Settings, Actions, Access).

```yaml
name: savant-task
run-name: savant ${{ inputs.branch }} (${{ inputs.mode }})
on:
  workflow_dispatch:
    inputs:
      task_b64: { description: "Task spec, base64 UTF-8", required: true }
      title: { required: true }
      base: { description: "SHA or ref to start from", required: true }
      branch: { required: true }
      mode: { description: "new or fix", default: "new" }
permissions:
  contents: write
jobs:
  run:
    uses: AINSEP/Jini/.github/workflows/savant-task.yml@<SHA>
    with:
      task_b64: ${{ inputs.task_b64 }}
      title: ${{ inputs.title }}
      base: ${{ inputs.base }}
      branch: ${{ inputs.branch }}
      mode: ${{ inputs.mode }}
      jini_ref: <SHA>
    secrets:
      SUBQ_API_KEY: ${{ secrets.SUBQ_API_KEY }}
```

All inputs are strings, so no `fromJSON` is needed.
