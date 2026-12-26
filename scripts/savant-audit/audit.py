#!/usr/bin/env python3
"""Savant code audit: chunk a repo by directory, ask SubQ Savant for findings, write data only.

Stdlib only. Reads the API key from the SUBQ_API_KEY environment variable.
Never applies fixes. Failed audit requests are reported after all requests finish.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import PurePosixPath

API_URL = "https://api.subq.ai/v1/chat/completions"
MODEL = "subq-savant-1.4"
CALL_TIMEOUT = 600
COST_IN_PER_M = 0.40
COST_OUT_PER_M = 2.00
CHARS_PER_TOKEN = 3.5
MAX_FILE_BYTES = 256 * 1024
JSON_MAX_BYTES = 64 * 1024
TEST_SAMPLE_RATE = 0.15  # fraction of test token budget relative to production chunks
SEVERITIES = ["critical", "high", "medium", "low"]
CATEGORIES = ["bug", "gap", "security", "architecture", "over-engineering", "dead-code", "test-gap"]

CODE_EXT = {".ts", ".tsx", ".js", ".mjs", ".cjs", ".py", ".vue", ".svelte", ".css", ".sql", ".yml", ".yaml"}
EXCLUDED_DIRS = {"dist", "build", "vendor", "node_modules", "__snapshots__", "coverage", ".next", "out", "generated", "__generated__"}
LOCKFILES = {"package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock", "Cargo.lock", "poetry.lock", "Pipfile.lock", "composer.lock", "Gemfile.lock"}
TEST_RE = re.compile(r"(\.|_)(test|spec)\.[a-z]+$|(^|/)(__tests__|tests?|e2e)/", re.I)
GENERATED_RE = re.compile(r"(\.generated\.|\.gen\.|\.min\.|\.d\.ts$|\.snap$|-lock\.|\.map$)", re.I)

PROMPT = """You are a meticulous senior code auditor. Below are source files from one feature area of a repository. Each file starts with `=== path ===` and every line is prefixed with its line number.

Audit the code for bugs, gaps, security problems, bad architecture, over-engineering, dead code and missing tests.

Rules:
- Report only what the quoted code shows. If you cannot quote evidence from the files below, do not report it.
- No style nits, naming opinions or formatting remarks.
- Do not propose fixes or write patches. Findings only.
- Architecture findings must name the tangle concretely: which modules or files depend on each other, and how.
- Prefer a short list of real, well-evidenced findings over a long speculative one.

Reply with ONLY a JSON array (no prose, no code fence). Each element:
{"severity": "critical|high|medium|low", "category": "bug|gap|security|architecture|over-engineering|dead-code|test-gap", "title": "short title", "file": "path from the === header", "line": <integer line number>, "evidence": "quoted code", "why": "why this is a problem", "confidence": <number 0..1>}
If there are no findings, reply with [].
"""


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def est_tokens(chars: int) -> int:
    return int(chars / CHARS_PER_TOKEN) + 1


# ---------------------------------------------------------------- collection

def git_files() -> list[str]:
    out = subprocess.run(["git", "ls-files", "-z"], check=True, capture_output=True).stdout
    return [p for p in out.decode("utf-8", "replace").split("\0") if p]


def under_paths(path: str, prefixes: list[str]) -> bool:
    if not prefixes:
        return True
    return any(path == p.rstrip("/") or path.startswith(p.rstrip("/") + "/") for p in prefixes)


def keep_file(path: str, size: int) -> bool:
    p = PurePosixPath(path)
    parts = set(p.parts[:-1])
    if parts & EXCLUDED_DIRS or p.name in LOCKFILES or GENERATED_RE.search(path):
        return False
    if any(part.startswith(".") and part not in (".github",) for part in p.parts[:-1]):
        return False
    if size > MAX_FILE_BYTES or size == 0:
        return False
    ext = p.suffix.lower()
    if ext in CODE_EXT:
        return True
    if ext == ".json":
        return size <= JSON_MAX_BYTES
    if ext == ".md":
        return p.parts[0] in ("docs", "specs", "spec")
    return False


def read_text(path: str) -> str | None:
    try:
        with open(path, "rb") as fh:
            data = fh.read()
    except OSError:
        return None
    if b"\0" in data:
        return None
    text = data.decode("utf-8", "replace")
    if ext_minified(path, text):
        return None
    return text


def ext_minified(path: str, text: str) -> bool:
    lines = text.count("\n") + 1
    return len(text) > 5000 and len(text) / lines > 400


def render(path: str, text: str) -> str:
    numbered = "\n".join(f"{i}: {ln}" for i, ln in enumerate(text.split("\n"), 1))
    return f"=== {path} ===\n{numbered}\n"


def collect(prefixes: list[str]) -> tuple[list[dict], list[dict]]:
    prod, tests = [], []
    for path in git_files():
        if not under_paths(path, prefixes) or not os.path.isfile(path) or os.path.islink(path):
            continue
        try:
            size = os.path.getsize(path)
        except OSError:
            continue
        if not keep_file(path, size):
            continue
        text = read_text(path)
        if text is None:
            continue
        body = render(path, text)
        entry = {"path": path, "dir": str(PurePosixPath(path).parent), "body": body, "tokens": est_tokens(len(body))}
        (tests if TEST_RE.search(path) else prod).append(entry)
    return prod, tests


# ------------------------------------------------------------------- chunking

def area_of(directory: str) -> str:
    return directory if directory != "." else "(repo root)"


def chunk_files(files: list[dict], budget: int, kind: str) -> list[dict]:
    """Group by directory; pack sibling/child directories together up to budget."""
    by_dir: dict[str, list[dict]] = defaultdict(list)
    for f in files:
        by_dir[f["dir"]].append(f)
    # Split oversized directories into budget-sized parts.
    units: list[tuple[str, list[dict], int]] = []
    for d in sorted(by_dir):
        items = sorted(by_dir[d], key=lambda f: f["path"])
        cur: list[dict] = []
        cur_t = 0
        part = 1
        for f in items:
            if cur and cur_t + f["tokens"] > budget:
                units.append((d if part == 1 and len(cur) == len(items) else f"{d} (part {part})", cur, cur_t))
                cur, cur_t, part = [], 0, part + 1
            cur.append(f)
            cur_t += f["tokens"]
        if cur:
            label = d if part == 1 else f"{d} (part {part})"
            units.append((label, cur, cur_t))
    # Pack adjacent units (sorted dir order keeps related dirs close) into chunks.
    chunks: list[dict] = []
    cur_units: list[tuple[str, list[dict], int]] = []
    cur_t = 0
    for u in units:
        if cur_units and cur_t + u[2] > budget:
            chunks.append(make_chunk(cur_units, kind, len(chunks)))
            cur_units, cur_t = [], 0
        cur_units.append(u)
        cur_t += u[2]
    if cur_units:
        chunks.append(make_chunk(cur_units, kind, len(chunks)))
    return chunks


def make_chunk(units: list[tuple[str, list[dict], int]], kind: str, idx: int) -> dict:
    files = [f for u in units for f in u[1]]
    areas = [area_of(u[0]) for u in units]
    area = areas[0] if len(areas) == 1 else f"{areas[0]} (+{len(areas) - 1} more dirs)"
    return {"kind": kind, "area": area, "areas": areas, "files": [f["path"] for f in files],
            "text": "".join(f["body"] for f in files), "tokens": sum(f["tokens"] for f in files)}


def sample_tests(chunks: list[dict], prod_budget_tokens: int) -> tuple[list[dict], list[dict]]:
    """Light sampling: keep test chunks until ~TEST_SAMPLE_RATE of production tokens is used."""
    allowed = max(int(prod_budget_tokens * TEST_SAMPLE_RATE), 1)
    kept, dropped, used = [], [], 0
    for c in chunks:
        if used < allowed or not kept:
            kept.append(c)
            used += c["tokens"]
        else:
            dropped.append(c)
    return kept, dropped


# ------------------------------------------------------------------------ API

class Usage:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.inp = 0
        self.out = 0

    def add(self, usage: dict | None) -> None:
        if not isinstance(usage, dict):
            return
        with self.lock:
            self.inp += int(usage.get("prompt_tokens") or usage.get("input_tokens") or 0)
            self.out += int(usage.get("completion_tokens") or usage.get("output_tokens") or 0)


def call_api(api_key: str, content: str, deadline: float | None = None) -> tuple[str | None, dict | None, str | None]:
    body = json.dumps({"model": MODEL, "messages": [{"role": "user", "content": content}]}).encode()
    last_err = None
    for attempt in range(3):
        req = urllib.request.Request(API_URL, data=body, method="POST", headers={
            "Authorization": f"Bearer {api_key}", "Content-Type": "application/json"})
        try:
            # A call that starts just before the deadline must not outlive the step's
            # 52-minute limit (deadline is 48), or the run is killed mid-call.
            timeout = CALL_TIMEOUT
            if deadline is not None:
                timeout = max(30.0, min(CALL_TIMEOUT, deadline + 180 - time.time()))
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode("utf-8", "replace"))
            text = data["choices"][0]["message"]["content"]
            return text, data.get("usage"), None
        except urllib.error.HTTPError as e:
            last_err = f"HTTP {e.code}: {e.read()[:300].decode('utf-8', 'replace')}"
            if e.code != 429 and e.code < 500:
                break
        except (urllib.error.URLError, TimeoutError, OSError, KeyError, IndexError, ValueError) as e:
            last_err = f"{type(e).__name__}: {e}"
        if attempt < 2:
            delay = 10 * (3 ** attempt)
            if deadline is not None and time.time() + delay + 60 >= deadline:
                last_err = f"{last_err} (not retried: overall deadline near)"
                break
            time.sleep(delay)
    return None, None, last_err


def parse_findings(text: str) -> list[dict] | None:
    """Tolerant parse: strip fences, then find the first balanced JSON array."""
    cleaned = re.sub(r"```(?:json)?", "", text)
    decoder = json.JSONDecoder()
    for m in re.finditer(r"\[", cleaned):
        try:
            val, _ = decoder.raw_decode(cleaned[m.start():])
        except ValueError:
            continue
        if isinstance(val, list) and all(isinstance(x, dict) for x in val):
            return val
    return None


def normalize(f: dict, chunk: dict, chunk_id: str) -> dict:
    sev = str(f.get("severity", "low")).lower()
    cat = str(f.get("category", "bug")).lower()
    try:
        line = int(f.get("line"))
    except (TypeError, ValueError):
        line = None
    try:
        conf = float(f.get("confidence"))
    except (TypeError, ValueError):
        conf = None
    return {"severity": sev if sev in SEVERITIES else "low", "category": cat if cat in CATEGORIES else cat,
            "title": str(f.get("title", "")).strip(), "file": str(f.get("file", "")).strip(), "line": line,
            "evidence": str(f.get("evidence", "")), "why": str(f.get("why", "")), "confidence": conf,
            "chunk": chunk_id, "area": chunk["area"], "pass": chunk["kind"]}


def run_chunk(api_key: str, chunk: dict, chunk_id: str, out_dir: str, usage: Usage,
              deadline: float | None = None) -> dict:
    result = {"chunk": chunk_id, "area": chunk["area"], "status": "ok", "findings": [], "error": None,
              "tokens": chunk["tokens"], "seconds": 0.0}
    if deadline is not None and time.time() >= deadline:
        result["status"] = "not_reached"
        log(f"chunk {chunk_id} skipped (deadline reached): ~{chunk['tokens']} tok  {chunk['area']}")
        return result
    log(f"chunk {chunk_id} start: ~{chunk['tokens']} tok  {chunk['area']}")
    t0 = time.time()
    prompt = PROMPT + "\n\nFILES:\n" + chunk["text"]
    text, u, err = call_api(api_key, prompt, deadline)
    usage.add(u)
    result["error"] = err
    if text is None:
        result["status"] = "failed"
    else:
        with open(os.path.join(out_dir, "raw", f"{chunk_id}.txt"), "w", encoding="utf-8") as fh:
            fh.write(text)
        parsed = parse_findings(text)
        if parsed is None:
            result["status"] = "unparsed"
        else:
            result["findings"] = [normalize(f, chunk, chunk_id) for f in parsed]
    result["seconds"] = round(time.time() - t0, 1)
    detail = f" error: {err}" if err else ""
    log(f"chunk {chunk_id} {result['status']}: ~{chunk['tokens']} tok  {result['seconds']}s  "
        f"{len(result['findings'])} findings  {chunk['area']}{detail}")
    return result


def atomic_write(path: str, write) -> None:
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        write(fh)
    os.replace(tmp, path)


# --------------------------------------------------------------------- report

def sev_rank(f: dict) -> tuple:
    s = SEVERITIES.index(f["severity"]) if f["severity"] in SEVERITIES else 9
    return (s, -(f["confidence"] or 0))


def md_escape(s: str) -> str:
    return s.replace("|", "\\|").replace("\n", " ")


def fmt_finding(f: dict) -> str:
    loc = f"{f['file']}:{f['line']}" if f["line"] else f["file"]
    conf = f"{f['confidence']:.2f}" if f["confidence"] is not None else "n/a"
    ev = f["evidence"].strip()
    block = f"```\n{ev}\n```\n" if ev else ""
    return f"- **[{f['severity']}/{f['category']}] {f['title']}** (`{loc}`, confidence {conf})\n  {f['why'].strip()}\n{block}"


def write_report(out_dir: str, findings: list[dict], results: list[dict], skipped: list[dict],
                 usage: Usage, repo: str, notes: list[str], not_reached: list[dict] | None = None) -> None:
    not_reached = not_reached or []
    findings = sorted(findings, key=sev_rank)
    sev_c = Counter(f["severity"] for f in findings)
    cat_c = Counter(f["category"] for f in findings)
    cost = usage.inp / 1e6 * COST_IN_PER_M + usage.out / 1e6 * COST_OUT_PER_M
    L = [f"# Savant audit: {repo}", "", f"Model `{MODEL}`. Findings are data only, unverified, and need triage.", "",
         "## Summary", "", f"Total findings: **{len(findings)}**", "",
         "| severity | " + " | ".join(CATEGORIES) + " | total |", "|---|" + "---|" * (len(CATEGORIES) + 1)]
    for s in SEVERITIES:
        row = [sum(1 for f in findings if f["severity"] == s and f["category"] == c) for c in CATEGORIES]
        L.append(f"| {s} | " + " | ".join(map(str, row)) + f" | {sev_c.get(s, 0)} |")
    other = {c: n for c, n in cat_c.items() if c not in CATEGORIES}
    if other:
        L += ["", "Other categories: " + ", ".join(f"{c}={n}" for c, n in other.items())]
    L += ["", "## Top 30 findings", ""]
    L += [fmt_finding(f) for f in findings[:30]] or ["_No findings._"]
    L += ["", "## Coverage", ""]
    ok = [r for r in results if r["status"] == "ok"]
    unp = [r for r in results if r["status"] == "unparsed"]
    bad = [r for r in results if r["status"] == "failed"]
    results = [r for r in results if r["status"] != "not_reached"]
    L.append(f"- Chunks audited: {len(ok)} of {len(results)} called")
    L.append("- Areas audited: " + ("; ".join(sorted({r['area'] for r in ok})) or "none"))
    L.append("- Areas skipped (cap or test sampling): " + ("; ".join(f"{s['area']} [{s['kind']}, ~{s['tokens']} tokens]" for s in skipped) or "none"))
    L.append("- Unparsed chunks (raw reply saved in raw/): " + ("; ".join(f"{r['chunk']} ({r['area']})" for r in unp) or "none"))
    L.append("- Failed chunks (API error): " + ("; ".join(f"{r['chunk']} ({r['area']}): {r['error']}" for r in bad) or "none"))
    L.append("- Not reached (overall deadline): " + ("; ".join(f"{r['chunk']} ({r['area']})" for r in not_reached) or "none"))
    for n in notes:
        L.append(f"- {n}")
    L.append(f"- Tokens in: {usage.inp:,}; tokens out: {usage.out:,}")
    L.append(f"- Estimated cost: ${cost:.2f} (ASSUMPTION: ${COST_IN_PER_M}/M input, ${COST_OUT_PER_M}/M output; not read from billing)")
    L += ["", "## All findings by area", ""]
    by_area: dict[str, list[dict]] = defaultdict(list)
    for f in findings:
        by_area[f["area"]].append(f)
    for area in sorted(by_area):
        L += [f"### {area}", ""] + [fmt_finding(f) for f in by_area[area]] + [""]
    meta = {"repo": repo, "model": MODEL, "tokens_in": usage.inp, "tokens_out": usage.out,
                   "estimated_cost_usd": round(cost, 4), "chunks_called": len(results),
                "unparsed": len(unp), "failed": len(bad), "skipped_areas": [s["area"] for s in skipped],
                "not_reached": [{"chunk": r["chunk"], "area": r["area"]} for r in not_reached]}
    atomic_write(os.path.join(out_dir, "report.md"), lambda fh: fh.write("\n".join(L) + "\n"))
    atomic_write(os.path.join(out_dir, "meta.json"), lambda fh: json.dump(meta, fh, indent=2))


# ----------------------------------------------------------------------- main

def main() -> int:
    started = time.time()
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--paths", default="", help="space-separated path prefixes; empty = whole repo")
    ap.add_argument("--max-chunks", type=int, default=40)
    ap.add_argument("--chunk-tokens", type=int, default=60000)
    ap.add_argument("--parallel", type=int, default=2)
    ap.add_argument("--deadline-minutes", type=float, default=48,
                    help="no chunk starts, and no retry happens, once this many minutes have passed since start")
    ap.add_argument("--out", default="savant-audit-out")
    ap.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", os.path.basename(os.getcwd())))
    ap.add_argument("--dry-run", action="store_true", help="collect and chunk, print plan, call nothing")
    args = ap.parse_args()

    prefixes = args.paths.split()
    prod_files, test_files = collect(prefixes)
    prod_chunks = chunk_files(prod_files, args.chunk_tokens, "production")
    test_chunks_all = chunk_files(test_files, args.chunk_tokens, "tests")
    prod_tokens = sum(c["tokens"] for c in prod_chunks)
    test_chunks, test_dropped = sample_tests(test_chunks_all, prod_tokens)
    ordered = prod_chunks + test_chunks
    selected, capped = ordered[: args.max_chunks], ordered[args.max_chunks:]
    skipped = [{"area": c["area"], "kind": c["kind"], "tokens": c["tokens"]} for c in capped + test_dropped]
    log(f"files: {len(prod_files)} production, {len(test_files)} test; chunks: {len(selected)} selected, {len(skipped)} skipped")

    if args.dry_run:
        for i, c in enumerate(selected):
            print(f"{i:03d} {c['kind']:10s} ~{c['tokens']:>7} tok  {c['area']}  ({len(c['files'])} files)")
        for s in skipped:
            print(f"SKIP {s['kind']:10s} ~{s['tokens']:>7} tok  {s['area']}")
        return 0

    api_key = os.environ.get("SUBQ_API_KEY", "")
    if not api_key:
        log("SUBQ_API_KEY is not set")
        return 2
    os.makedirs(os.path.join(args.out, "raw"), exist_ok=True)
    usage = Usage()
    deadline = started + args.deadline_minutes * 60
    jobs = [(f"{i:03d}", c) for i, c in enumerate(selected)]
    results: list[dict] = []
    lock = threading.Lock()
    notes = ["No auditable files matched."] if not selected else []

    def checkpoint() -> None:
        """Rewrite findings.json, report.md and meta.json from everything finished so far."""
        with lock:
            done = sorted(results, key=lambda r: r["chunk"])
            findings = [f for r in done for f in r["findings"]]
            atomic_write(os.path.join(args.out, "findings.json"), lambda fh: json.dump(findings, fh, indent=2))
            write_report(args.out, findings, done, skipped, usage, args.repo, notes,
                         [r for r in done if r["status"] == "not_reached"])

    def worker(cid: str, c: dict) -> dict:
        r = run_chunk(api_key, c, cid, args.out, usage, deadline)
        with lock:
            results.append(r)
        checkpoint()
        return r

    checkpoint()
    with ThreadPoolExecutor(max_workers=max(1, min(args.parallel, 10))) as pool:
        futures = [pool.submit(worker, cid, c) for cid, c in jobs]
        for fut in futures:
            fut.result()

    called = [r for r in results if r["status"] != "not_reached"]
    failed = sum(r["status"] == "failed" for r in called)
    if failed:
        log(f"{failed} of {len(called)} audit requests failed")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
