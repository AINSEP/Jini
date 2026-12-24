---
'@jini-ai/provider-plugins': patch
---

The SQLite trace no longer writes a row for every one of a flood of identical quick successes. It saves the first 10 a minute, then one span that carries their count, total and longest time. A saved trace stays complete: what runs inside a request is saved or folded with it, and repeats inside one request are only counted under that request. Failed and slow work, AI runs, tool calls, budget cuts and errors are always saved, with the whole trace they happen in. Timing reports keep the same counts and totals. A span with a `repeat.count` attribute stands for that many calls, so count it that way when querying the file directly.
