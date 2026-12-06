# Codex store size ratchet

- Done — merged `c9c9ec129` into `ccf06eab0` with no conflicts. The merge retained main's 121-line allowance.
- Done — wrote `keeps assistant message renderer functions within 50 code lines` in `scripts/__tests__/message-row-renderer-size.test.ts` before splitting the renderer factories in `MessageRow.hooks.tsx`. Kept the renderer output, callbacks, keys, export and why-comments. Removed the entry from `scripts/size-debt.json` because the hook now falls below the gate's 80-line reporting floor.
- Left — cloud CI verification. No tests, lint, typecheck, install or build ran locally.
- Plan deviations — the checkout ref pointed at the AINSEP plugin commit `68dac3c66` while the staged tree matched `ccf06eab0`. Prepared the repair separately to preserve both histories.
- Follow-up — run cloud CI on the repaired history.
