# Scheduler

Register the `reminder` handler from `lib/handlers.mjs` on a RoutineService. Hosts that can start an agent run can also register `createAgentRunHandler`. Its `startRun(context)` receives the routine execution signal, usage callback, grants and spend gate. Return a completion promise and optional refs. Judged jobs use a final JSON object with a boolean `notify` and string `text`.

Bind each tool contribution with `withWorkspace({ scheduler, timeZone, resolveAnchor })`. `createSchedulerPort` accepts workspace-scoped RoutineCommands, RoutineService, the actor, and the engine's `listRoutineOccurrences` function. In agent contexts pass `agentApprove` using the host’s existing exact-draft approval store. Provide a user-mode port for the page. Bind calendar store `publish` events through `bindReminderAnchors` with the workspace port’s `listAnchored`, `moveAnchored` and `cancelAnchored` callbacks, and register the calendar source if the host uses the calendar provider registry.

Use `readAgentPluginHtmlFragment` to load `ui/scheduler.html`. Call `mountScheduler({ root, invoke, rules }, { showRunLimits, locale, translate })` with the fragment, the user-mode tool invocation function, and the picker rules exported by `@jini-ai/ui/core`.

See [notification delivery](notify/README.md) for per-platform setup. Use `createSqliteRoutineAheadLedger` from the daemon’s SQLite routine subpath. For cooperative lease handover, set `RoutineServiceOptions.holderVersion` to a monotonically increasing app build number.

`showRunLimits: false` leaves out the "Run limits and spending" section and its auto-pay box (default: shown). The page then sends no limits or spending settings, so saved ones stay as they are.

Page text is English, with Spanish built in. `locale` (default: the nearest `lang` attribute) picks it and formats dates. `translate(key, locale)` replaces any text, keyed by the English wording; return `undefined` to keep the built-in text.
