---
'@jini-ai/provider-plugins': patch
---

The SQLite trace no longer writes a row for every one of a flood of identical quick successes. It saves the first 10 a minute, then one span that carries their count, total and longest time. Failed and slow work, AI runs, tool calls and errors are always saved, and timing reports keep the same counts and totals.
