# Tool granularity: when to merge sibling tools, when to keep them split (draft, 2026-12-17)

Status: draft from the owner's 12-17 decision ("merge same-risk siblings"). It sits alongside
`tool-description-standard-proposal-2026-12-17.md`: that doc covers what a tool's text says, and
this one covers how many tools there are.

## The problem it prevents
We keep splitting one capability into near-identical tools: `comments_approve_comment`,
`comments_mark_comment_spam`, `comments_trash_comment`, `comments_restore_comment`. Each has the
same arguments and the same vocabulary, so search can't tell them apart and returns the wrong
sibling. Rewriting their text helps a little. On the 12-17 sample (sample-40, 81 queries), the
agent still picked the wrong sibling 19–31% of the time after the rewrites.

## The rule
Merge sibling tools into ONE tool with an enum argument (`action`, `status` or `view`) when **all**
of these hold:
1. **Same target:** they act on the same resource, identified by the same id argument(s).
2. **Same arguments:** apart from the verb, their input schemas are identical, or differ only in
   an argument that applies to just one value (e.g. `key`, used only by `view: raw`).
3. **Same risk class:** the same `sideEffects` and the same approval level. "Reversible
   state change" is one class. So is "read-only".
4. **The values are peers:** none is a precondition or a gate for another.

Keep them **split** when any of these hold:
- **The risk differs:** one is irreversible (tombstone, purge, hard delete) and the others aren't.
- **Plan vs execute:** a dry-run or plan step and the step that applies it stay two tools, so
  approval can gate the second.
- **The timing or audience of an external effect differs:** send now vs schedule vs resume a
  delivery.
- **Create vs mutate:** they need different arguments, and "rename" needs an id that "create"
  produces.
- **Different approval or authorization:** the host would gate them differently.

When in doubt, keep them split and give each a distinguisher (an `alternatives[].distinguisher`).
A wrong merge hides a risky action behind a harmless one. A wrong split only costs search accuracy.

## What a merged tool must carry
- `action` (or `status` or `view`), with a one-line meaning per value that is true to the code (the
  blind judge checks this).
- `search.aliases`: every old tool id, so old prompts, logs and host configs still resolve.
- A **coverage map**, `oldId → { tool, args: { action: value } }`, kept in the package next to the
  tool definitions.
- Keywords that cover every value's verbs (approve, spam, trash, restore), so a query for any of
  them finds the merged tool.
- **One search entry per action** (measured 12-17, see below). The catalog indexes each value as
  its own searchable entry, with that action's own focused title, purpose and keywords, and every
  entry returns the one merged tool (results are de-duplicated). The agent still sees one tool;
  search still sees one sharp entry per verb. A single merged description is not enough: it
  mentions each verb once in a longer text, BM25 length normalisation dilutes it, and a
  neighbouring tool overtakes it ("approve the pending comment" lost to the moderation-queue
  reader). Indexing the action words or old ids in an extra id-weight field did not fix this,
  because BM25F saturates a term once it already appears.

## How we keep proving that every capability still has a tool
1. **Coverage test:** every entry in the coverage map resolves to a registered tool, and its enum
   value exists in that tool's schema. If someone deletes a value, the test fails.
2. **Search benchmark** (`scripts/tool-search-eval`): a query whose expected tool was merged
   counts as a hit when the merged tool comes back. Wrong-sibling top-1 is the metric this rule
   exists to lower.
3. **Argument-choice check (new):** merging moves part of the decision from search into choosing
   an argument. For each labelled query, a model gets the merged tool and must produce the call;
   we check that the `action` value is right. A merge that lowers wrong-sibling but raises
   wrong-action has not helped.

## Spotting candidates automatically (proposed lint)
At catalog build time, group tools by `domain` and resource id argument. Then flag any group
whose input schemas are identical apart from the verb and whose `sideEffects` match: "merge
candidate: X, Y, Z". The flag is a warning, not an error. The rule above decides, and the reason
for keeping a group split goes in `alternatives[].distinguisher`.

## Worked example: sample-40, 12-17
| Merged | Values | Kept separate (why) |
|---|---|---|
| comments approve/spam/trash/restore | approve, spam, trash, restore | — |
| content_type deprecate/reactivate | deprecate, reactivate | tombstone (irreversible) |
| taxonomy assign/unassign terms | assign, unassign | rename (different args) |
| settings get_raw/get_effective | view: raw, effective | — |
| — | — | backup/db plan vs execute; newsletter send/schedule/resume; identity role create vs rename |

## Results, 12-17 (81 CMS host queries whose expected tool is in sample-40; new BM25F ranker)
Writers ran through OpenCode's free models, blind (our outputs and the queries were hidden while they ran).
A query whose expected tool was merged counts as a hit on the merged tool. Wrong-sibling is top-1 on a
listed sibling, over the queries that still have a separate sibling (26 before merging, 22 after).

| Writer | Variant | top-1 | R@5 | wrong-sibling |
|---|---|---|---|---|
| original text | separate | 55.6 | 81.5 | 30.8 |
| original text | merged, per-action entries | 59.3 | 86.4 | 27.3 |
| Savant | rewritten, separate | 63.0 | 87.7 | 30.8 |
| Savant | rewritten, merged, one entry | 63.0 | 86.4 | 22.7 |
| Savant | rewritten, merged, per-action entries | **67.9** | **88.9** | 22.7 |
| DeepSeek (2 runs) | rewritten, separate | 60.5 / 63.0 | 86.4 / 85.2 | 30.8 / 19.2 |
| DeepSeek | rewritten, merged, one entry | 60.5 | 85.2 | 22.7 |
| DeepSeek (2 runs) | rewritten, merged, per-action entries | 64.2 / 65.4 | 86.4 / 86.4 | 22.7 / 13.6 |

On the current main scorer, a merged tool with one entry fell from 56.8 to 50.6 top-1 (Savant),
which is how the per-action requirement was found. Two DeepSeek runs of the same prompt differ by
about 2.5 points top-1, so smaller gaps are noise.

Still open: the argument-choice check (does the agent pick the right `action` once it has the
merged tool), and the judge's verdict on the enum-value meanings.
