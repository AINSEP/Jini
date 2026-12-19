# savant-audit

Cloud code audit using SubQ Savant. It produces data only (findings about bugs, gaps, security, architecture, dead code, test gaps). It never applies fixes.

## Add a caller to a repo

1. Add the repo secret `SUBQ_API_KEY`.
2. Add `.github/workflows/savant-audit.yml`:

```yaml
name: savant-audit
on:
  workflow_dispatch:
    inputs:
      paths: { description: "Path prefixes (space-separated); empty = whole repo", default: "" }
      max_chunks: { default: "40" }
jobs:
  audit:
    uses: AINSEP/Jini/.github/workflows/savant-audit.yml@<jini sha>
    with:
      jini_ref: <jini sha>
      paths: ${{ inputs.paths }}
      max_chunks: ${{ fromJSON(inputs.max_chunks) }}
    secrets:
      SUBQ_API_KEY: ${{ secrets.SUBQ_API_KEY }}
```

Pin the same SHA in `uses:` and `jini_ref`. A `workflow_dispatch` workflow must exist on the default branch before it can be started. Reusable workflows from another private repo need AINSEP/Jini to allow access (Settings, Actions, Access).

Output: artifact `savant-audit-<repo>-<run_id>` holding `findings.json`, `report.md`, `meta.json`, `raw/`. The top of `report.md` is also written to the job summary. Exit code is 0 even with findings; it is non-zero only if every API call failed.

Local dry run (collects and chunks, no API call): `python3 scripts/savant-audit/audit.py --dry-run`.

Cross-repo roll-up: download the artifacts into one folder, then `python3 scripts/savant-audit/aggregate.py <folder>`.

## Cost math

Tokens are estimated as chars / 3.5. Default `chunk_tokens` is 200000 and `max_chunks` is 40, so at most about 8M input tokens per run.

Assumed rates (not read from billing): $0.40 per million input, $2 per million output.

- 8M input tokens: $3.20
- Output, say 4K tokens per chunk x 40 chunks = 160K: $0.32
- Worst case per run is roughly $3.50. A repo of 2M tokens is about $0.80 plus output.

The org-wide concurrency limit is 10 calls; default `parallel` is 2, so several repos can run at once. Each call has a 900 s timeout and two retries on 429 or 5xx.
