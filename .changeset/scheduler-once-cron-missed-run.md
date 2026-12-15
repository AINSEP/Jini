---
"@jini-ai/daemon": patch
"@jini-ai/core": patch
"@jini-ai/admin": patch
---

Routines can run `once` at a set time or on a `cron` schedule. Cron expressions use the daemon's own time-zone-aware parser, with no new dependency.

Daily, weekday and weekly presets now follow the same DST rule as cron. A wall time inside a spring-forward gap fires at the transition instant (02:30 fires at 03:00), and a wall time repeated by fall-back fires once, at its first occurrence. A preset used to fire after the gap at the shifted time, and fire again at the second occurrence of a repeated hour. Presets also no longer skip the day before a 23-hour day.

A routine's new `missedRun` setting decides what happens to slots missed while the host was stopped or asleep. `catch-up-one`, the default, runs one late run for all of them. `skip` runs nothing and records one `skipped` run with `missedCount`, `slotAt` (the first missed slot) and `lastSlotAt`; a missed `once` routine is turned off. The routine HTTP routes accept `missedRun` and refuse any other value.

SQLite migration 0003 (`0003_jini_routine_jobs`, pinned) adds the routine job, missed-run, limits, delivery, grants, spend, anchor and tenant columns, the run count, sequence and cost columns, and the `jini_routine_run_entries` and `jini_routine_spends` tables. Existing routines read back unchanged.

Pass `store` to every `RoutineService` that runs `once` routines, so a finished once routine is turned off: `new RoutineService({ persistence, store })`. Without it the routine stays enabled with no next run, and the service logs `ROUTINES_ONCE_WITHOUT_STORE` once.

In `@jini-ai/core`, `RoutineRow` gains optional `missedRun` and `tenant`, and `RoutineRunSummary` gains the `skipped` status with optional `missedCount` and `lastSlotAt`. All the additions are optional, so existing consumers keep compiling. `@jini-ai/admin` labels once and cron schedules and shows skipped runs as "Skipped".
