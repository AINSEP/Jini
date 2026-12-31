# Source map

Upstream extraction at commit `a99665d7cc3d8a2948a44565bf9f16ea93b008e2`.

| Upstream path | Local path | Changes |
| --- | --- | --- |
| `features/tasks/src/adapters/schedule/service.ts` | `lib/handlers.mjs` | Extracted the reminder outcome and history entry, bound them to RoutineService, and added late and ahead content. |
| `features/tasks/src/tools/schedules.ts` | `tools/*.mjs` | Adapted reminder shorthand normalization and schedule read/write intents to the workspace port and requested tool names. |
| `packages/contracts/src/task-schedules.ts` | `jini-agent-tools.json` | Retained offset/limit and history cursor inputs. Mapped timing, job and delivery to the shared routine contract. |
| `src/core/sources.mts` (the desktop host's calendar plugin) | `providers/event-source.mjs` | Extracted timed and dense calendar projection and moved recurrence calculation behind the routine occurrence port. |
| `packages/notifications/src/service.ts` | `notify/core.mjs` | Adapted channel dispatch to the Phase 2 durable delivery checkpoint, preserving per-delivery idempotency and adding ahead reconciliation. |
| `apps/desktop/src/main/composition/bridges/notification-native.ts` | `notify/macos.mjs` | Retained host-defined app identity and per-delivery identifiers, with a native notification-center bridge for ahead delivery. |
