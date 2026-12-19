#!/usr/bin/env python3
"""Aggregate savant-audit artifacts from many repos into one SUMMARY.md.

Usage: aggregate.py <dir-of-downloaded-artifacts> [-o SUMMARY.md]
Each artifact directory contains findings.json (and optionally meta.json).
Stdlib only.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter

SEVERITIES = ["critical", "high", "medium", "low"]


def load(path: str):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def repo_name(dirpath: str, root: str, meta) -> str:
    if isinstance(meta, dict) and meta.get("repo"):
        return str(meta["repo"])
    name = os.path.basename(os.path.relpath(dirpath, root).split(os.sep)[0])
    if name.startswith("savant-audit-"):
        name = name[len("savant-audit-"):]
        name = name.rsplit("-", 1)[0] if name.rsplit("-", 1)[-1].isdigit() else name
    return name


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    ap.add_argument("-o", "--output", default=None)
    args = ap.parse_args()
    out = args.output or os.path.join(args.root, "SUMMARY.md")

    all_f, per_repo, cost = [], {}, 0.0
    for d, _dirs, files in os.walk(args.root):
        if "findings.json" not in files:
            continue
        data = load(os.path.join(d, "findings.json"))
        meta = load(os.path.join(d, "meta.json")) if "meta.json" in files else None
        if not isinstance(data, list):
            continue
        repo = repo_name(d, args.root, meta)
        per_repo[repo] = {"findings": len(data), "meta": meta or {}}
        cost += float((meta or {}).get("estimated_cost_usd") or 0)
        for f in data:
            f["repo"] = repo
            all_f.append(f)

    def key(f):
        s = SEVERITIES.index(f.get("severity")) if f.get("severity") in SEVERITIES else 9
        return (s, -(f.get("confidence") or 0), f["repo"])

    all_f.sort(key=key)
    L = ["# Cross-repo Savant audit summary", "", f"Repos: {len(per_repo)}; findings: {len(all_f)}; estimated cost (assumed rates): ${cost:.2f}", "",
         "## By repo", "", "| repo | " + " | ".join(SEVERITIES) + " | total | unparsed | failed | skipped areas |", "|---|" + "---|" * (len(SEVERITIES) + 4)]
    for repo in sorted(per_repo):
        c = Counter(f.get("severity") for f in all_f if f["repo"] == repo)
        m = per_repo[repo]["meta"]
        L.append(f"| {repo} | " + " | ".join(str(c.get(s, 0)) for s in SEVERITIES) +
                 f" | {per_repo[repo]['findings']} | {m.get('unparsed', '?')} | {m.get('failed', '?')} | {len(m.get('skipped_areas', []))} |")
    L += ["", "## Ranked findings (critical and high)", ""]
    for f in all_f:
        if f.get("severity") not in ("critical", "high"):
            continue
        loc = f"{f.get('file', '')}:{f.get('line')}" if f.get("line") else f.get("file", "")
        L.append(f"- **[{f.get('severity')}/{f.get('category')}] {f.get('title', '')}** `{f['repo']}` `{loc}`\n  {str(f.get('why', '')).strip()}")
    L += ["", "## Medium and low", ""]
    for f in all_f:
        if f.get("severity") in ("critical", "high"):
            continue
        loc = f"{f.get('file', '')}:{f.get('line')}" if f.get("line") else f.get("file", "")
        L.append(f"- [{f.get('severity')}/{f.get('category')}] {f.get('title', '')} `{f['repo']}` `{loc}`")
    with open(out, "w", encoding="utf-8") as fh:
        fh.write("\n".join(L) + "\n")
    print(f"wrote {out}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
