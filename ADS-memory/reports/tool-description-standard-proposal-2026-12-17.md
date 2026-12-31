# Tool description standard: proposal (2026-12-17, jini-0d)

Status: proposal for the owner. Build target: 12-18 night pass.

## Why
Self-audits on 12-17 (TOOL-DESC-AUDIT.md in handoff/stress-test-2026-12-17):
- Second consumer: 140 of 216 boilerplate descriptions.
- Consumer C: 5/10 over 406 tools; 78% have no keywords.
- Consumer A: 6/10 over 98 tools; none has keywords.

Nobody has a findability test. On the Jini side, `search.queries` exists in ToolMetadata, but nothing indexes it or tests it.

## Today's catalog (packages/registry/src/tool-catalog/sqlite.ts)
- Columns: id, description, keywords, usage_notes, input_schema_json, source.
- FTS5 bm25 weights: id 6, description 1, keywords 4, usage_notes 0.5.
- `search.queries`, title, related tools and returns are not in the table.
- `source` is not ranked, so 90 vendor tools with wordy descriptions outrank an app's own core tools.

## Proposed columns
| column | what | FTS weight |
|---|---|---|
| id | verb_noun name | 6 |
| title | 3-6 word action name ("Read a file or attachment") | 5 |
| summary | one sentence, at most 120 chars, in user words: what it does. Shown in search results | 3 |
| keywords | 8-20 words a user would type, including synonyms | 4 |
| queries | 3 example requests in a user's own words (newline-joined) | 4 |
| description | the long text, built from the sections below | 1 |
| usage_notes | ordering and prerequisites ("call X first") | 0.5 |
| related | sibling tool ids ("use X instead when ...") | not indexed |
| returns | one line on what comes back | not indexed |
| input_schema_json | every property has a description; one example | - |
| source, side_effects, approval_class | provenance and risk | rank tie-break: own app's first-party tools before vendor tools |

## Template for the long description (sections in fixed order)
```
<summary sentence>
Use when: <the user situations>.
Don't use when: <near-miss situations> — use <sibling_id> instead.
Arguments: <only what the schema cannot say: how to obtain ids, units, defaults>.
Returns: <shape and the field to use next>.
Side effects: <what it changes; what it does NOT change>.
Fails when: <refusals and their error codes>.
```

## Enforcement (a lint, then a test)
1. Lint at registration or in CI:
   - summary is present and at most 120 chars
   - at least 8 keywords and 3 queries
   - every input property has a description
   - "Use when / Returns / Fails when" are present
   - no description suffix is shared by more than 3 tools (catches a second consumer's boilerplate)
2. Findability test helper in `@jini-ai/registry/tool-catalog-builder`: seed the catalog, then run every tool's queries through searchToolCatalog. Each tool must rank in the top 3 for its own queries, and it reports confusable pairs (tools that win each other's queries). Apps run it over their own catalog in CI.

## Rewrite flow per app
A model writes descriptions in batches by domain from the tool's source, the lint and test gate them, and the app's Claude session spot-checks. Which model does the writing gets picked by a small bake-off on 20 tools, scored by the findability test.

## Prior art to reuse
- The CMS host already has per-case findability tests against its real catalog, requiring a top-3 rank: apps/website/src/assistant/__tests__/tool-search-keywords.operator-requests.test.ts. It does not require every tool to be findable. Start the Jini helper from this file.

## Swappable search pipeline (owner direction, 12-17, jini-e6)
The owner wants every piece swappable so it can keep improving until top-1 reaches 100%: the prompts, the writer model, the search engine, the database, the keyword weights, and later paradigms nobody has named yet. Until then this step is prone to error, so no stage may be hard-wired.

Each stage is a port with a default. One config object names every stage, and the eval harness gates every swap.

| # | stage | port | options today | default |
|---|---|---|---|---|
| 1 | catalog store | `ToolCatalogStore` | memory, SQLite (later Postgres or a vector DB) | memory for tests, SQLite for hosts |
| 2 | description source | rows carry `descVersion` (writer, prompt id, date) | original, any writer × prompt version, side by side | latest version that passed the gate |
| 3 | fields and weights | `fields: {key, weight}[]` as config | `TOOL_SEARCH_FIELDS` plus extra fields (aliases, queries) | `TOOL_SEARCH_FIELDS` |
| 4 | text analyzer | `ToolSearchAnalyzer` (tokenize, stem, synonyms) | current stemmer | current |
| 5 | retriever | `ToolSearchEngine` (exists on fix/one-tool-search-ranker) | bm25f, MiniSearch, Orama, Fuse, SQLite FTS5; later embeddings; several at once with rank fusion | pick by the table below |
| 6 | reranker | `DecisionProvider` (planned in core) | none, Jev, SubQ Snap, any LLM | none until wired, then Jev or Snap |
| 7 | granularity | merge/split rule (tool-granularity-merge-split-rule-2026-12-17.md) | one entry per action, mapped back to the merged id | one entry per action |

Shape: `createToolSearch({ store, fields, analyzer, engines, fusion, reranker, rerankTopK })`. Every key is optional and falls back to its default.

The harness (`scripts/tool-search-eval`) is the gate:
- It takes a list of configs and reports top-1, R@5, wrong-sibling, no-match false positives, p95 latency and cost per query.
- A swap ships only if top-1 on the frozen query set does not drop.
- Every production miss found in the SQLite trace file is added to the query set.
- A held-out share of the queries is never shown to writers or used for tuning, so the score doesn't measure overfitting.

### Evidence, 12-17 (81 CMS host sample queries, top-1 / R@5)
| text | bm25f | MiniSearch | FTS5 | Orama | Fuse |
|---|---|---|---|---|---|
| original | 55.6 / 81.5 | 60.5 / 84.0 | 54.3 / 84.0 | 51.9 / 76.5 | 32.1 / 55.6 |
| savant-oc rewrite | 63.0 / 87.7 | 71.6 / 90.1 | 70.4 / 91.4 | 59.3 / 85.2 | 34.6 / 58.0 |
| sonnet rewrite | 65.4 / 90.1 | 77.8 / 91.4 | 76.5 / 92.6 | 61.7 / 81.5 | 39.5 / 60.5 |
| sonnet rewrite, merged per action | 69.1 / 90.1 | **80.2** / 91.4 | 77.8 / 92.6 | 63.0 / 81.5 | 42.0 / 61.7 |

The reranker on bm25f top-5 (savant-oc text) lifts top-1 from 63.0 to 90.1 with Jev, and to 88.9 with Snap. Both hit the R@5 ceiling, fixing 22 queries and breaking 0 (Jev) or 1 (Snap). Wrong-sibling falls from 30.8% to 7.7% (Jev) and 3.8% (Snap). Each costs about 6–10 s for 156 calls in parallel.

On the full 140 matched the CMS host queries, top-1 goes from 66.4 to 87.9 (Jev) and 87.1 (Snap). The reranker's confidence also flags no-match queries: a mean of 0.64 on them vs 0.93 on matched ones.

What this means:
- The reranker is the largest single lever.
- After it, the ceiling is R@5, so recall at 5 (retriever plus text) becomes the number to raise.
- MiniSearch and FTS5 beat our bm25f by 6–12 points on rewritten text, so the default retriever must be chosen by measurement, not fixed.

### Decision engine as the selector, not a reranker (owner correction, 12-17)
The owner's intent: Jev or SubQ Snap receives the whole catalog and picks the tool. Keyword search is not a step in front of it. Measured on 12-17:

| catalog given to the engine | text | Jev top-1 | Snap top-1 | input tokens per query |
|---|---|---|---|---|
| 40 sample tools (81 queries) | original | 98.8 | 100 | ~5K |
| 40 sample tools | Sonnet or Savant rewrite | 100 | 100 | ~2.5–3K |
| all 352 CMS host tools (140 queries) | original | 98.6 | 97.9 | ~40–45K |
| all 352 CMS host tools | Sonnet rewrite of the 40 | 99.3 | 99.3 | ~38–42K |

Wrong-sibling was 0% in every run.
- Jev caps a question at 255 options, so for 352 tools it ran two halves plus a final two-way pick. Snap takes up to 2,500 options in one question.
- Snap's 352-tool run took about 2 s per query; Jev's three-call run about 0.8 s.
- Snap costs about $0.04 per million input tokens, so about $0.0016 per query at 352 tools.
- The few misses are genuinely ambiguous requests, e.g. "open the welcome email template html" picked list instead of get. Low confidence (0.2–0.45) marks most of them, so a confidence threshold could ask the agent to confirm.

Pipeline consequences:
- Stage 6 becomes the **selector**: a DecisionProvider given the full catalog.
- Keyword search (stage 5) becomes the **offline fallback** for when no provider is configured or the API fails. It also becomes an optional **prefilter** when a catalog is over the provider's option or context limit; at that point what matters is top-50 recall, not top-1.
- Better descriptions still help: they halve the tokens per query and lift the original-text misses.

### OpenRouter vs OpenCode, settled (12-17)
DeepSeek 4.1 Flash, same prompts, bm25f / MiniSearch top-1 on 81 queries:
- OpenRouter: 65.4 / 75.3.
- OpenCode default: 60.5 and 63.0 over two runs.
- OpenCode clean (own system prompt, MCP tools off): 65.4 / 71.6.

So the gap came from OpenCode's built-in agent prompt and tool definitions, not from the model or the route. Run free writers through OpenCode with a custom agent prompt and MCP disabled (`run_oc3.sh`), and set an output cap above 32K: the clean run reasons longer and batch A hit the 32K cap once. With Snap or Jev as the selector, every writer scores 100% on the 40-tool set, so the writer matters mainly for tokens per query and for the keyword fallback.

### Vendor decision engines (checked 12-17)

- **Google: Gemini Decisions API** (`gemini-decision-2`, `POST generativelanguage.googleapis.com/v1beta/decisions`)
  - A real cheap choice engine, launched 2026-11-11.
  - $0.10 per 1M input tokens; output is free.
  - Accepts 2–255 options per question, so the 352-tool catalog is split in two halves and then a final pick, the same way as Jev.
  - Tier-1 limit: 3M input tokens per minute.
  - Measured on our eval:
    - 40 tools, 81 queries: 100% top-1, 0% wrong sibling.
    - 352 tools, 140 queries: original text 99.3% (136 scored; 4 hit the rate limit), Sonnet rewrites 99.3%.
    - About 40–42K tokens per query, about $0.004 per query.
- **OpenAI: Decisions API** (public beta 2026-10-06, built on Luna).
  - Not tested: no OPENAI_API_KEY on this Mac.
  - Third parties question its calibration.
- **Anthropic:** no decision model.
  - The tool search tool (`defer_loading`, regex or BM25) runs inside the main model's turn. It keeps up to 10,000 deferred tools out of context.
  - A custom search tool can return `tool_reference` blocks.
  - So a Jini `DecisionProvider` can sit behind Claude's custom tool search with no change to the agent loop.
- **OpenAI `tool_search` and Gemini Tool Retrieval:** both are deferred loading inside the main model, the same idea as Anthropic's tool search.
- **Design:**
  - `DecisionProvider` providers: jev, snap, gemini-decisions, openai-decisions, and keyword fallback.
  - The host runs the selector on each user turn.
  - Only the winning tools' schemas load, either as `tool_reference` or as the only tools passed to the model.
  - Below the confidence threshold, the top-k tools load instead of one.

### Tool matching module: design after the Codex and Gemini review (12-17)

Jev, Snap and Gemini all return a probability for every option (checked by calling each one).

Both reviewers agreed on these changes:

1. **Hybrid, not per-turn replacement.**
   - Box 2 seeds the tools on the first model call only. After that the tool list is frozen, to keep the prompt cache.
   - The model calls `find_tools` when it needs more tools. Discovered tools are appended, never swapped.
   - On Anthropic, Box 2 plugs in through `tool_reference`. On OpenAI, it plugs in through `tool_search` in client mode.
   - The system prompt carries a short capability directory, one line per area, so the model knows what it can search for.
2. **Measure local recall@50/100/200 before building chunking.** If MiniSearch on the rewritten text reaches about 99.5% recall at 200, use one decision pass over those candidates instead of splitting the catalog.
3. Add a NONE option to every decision question. Size the shortlist adaptively (minimum 5, maximum 15). Never pass a single tool. Box 2 never asks the user. Local scores are not probabilities.
4. **Security.**
   - Remote matching needs explicit opt-in. "auto" must not send user text to a vendor just because a key exists.
   - Engine endpoints and keys are set only at global or user scope, never workspace.
   - Each key is bound to its vendor's host. Custom URLs get SSRF checks.
   - Tool descriptions are untrusted input.
   - Remove secrets from miss traces.
5. **Reliability.** Walk the priority list within a 1.5–2 s budget. Each engine gets a circuit breaker, and 401/402 shows in the UI. Box 2 is skipped entirely when an agent has 30 tools or fewer.
6. **Packaging.**
   - The core package has no native dependencies: dialects, preset data, MiniSearch, the orchestrator and `find_tools`.
   - Settings, vault and UI live in the host.
   - New dialects use `registerDialect()`, not a plugin loader.
   - The MiniSearch/FTS5 user toggle is dropped.
7. **Eval.**
   - Use the same query set for every engine. Gemini noticed the keyword table used 81 queries while the decision engines used 140.
   - Add no-tool, multi-tool and multi-turn cases.
   - Report recall@k, end-to-end success and cost.
   - Keep a frozen holdout set.

We rejected Codex's "store sanitized error categories, not raw vendor messages". The owner wants vendor messages kept, with secrets removed.

Full reviews: .local-artifacts/handoff/tool-matching-review-{codex,gemini}.txt
