# Tool selection benchmark

The shared search ranker returned the intended tool first for 15 of 40 independent requests and in the first three for 26. The benchmark uses all 36 entries in the current document, spreadsheet, note and sticky manifest. It ranks tools using their descriptions and search metadata. Each request was written before running the ranker. The previous 22/40 score has no available query set or model configuration in this checkout, so these results are a separate baseline.

Run `node --import tsx scripts/tool-search-eval/office-selection.mjs` after installing workspace dependencies. The report prints the expected tool, the first result and the expected tool's rank for every miss. A rank of zero means the expected tool was absent from the results.

| Observed cause | Misses | Examples |
| --- | ---: | --- |
| Missing vocabulary | 7 | Everyday terms such as “notebook entries”, “retitle” and “release the reminder” yielded no match for the intended tool. |
| Wrong direction | 3 | A download ranked below an import twice, and outgoing note links ranked below incoming links once. |
| Cross-family competition | 9 | Shared words such as “list”, “note” and “revision” brought up a tool for a different kind of content. |
| Wrong operation in the same family | 6 | Opening a document outranked duplicating, rewriting or formatting it. Creating a sticky outranked listing or moving one. |

This measures retrieval before model selection or tool execution.
