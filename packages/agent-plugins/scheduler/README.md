# Scheduler

Register the `reminder` handler from `lib/handlers.mjs` on a RoutineService. Hosts that can start an agent run can also register `createAgentRunHandler`. Its `startRun(context)` receives the routine execution signal, usage callback, grants and spend gate. Return a completion promise and optional refs. Judged jobs use a final JSON object with a boolean `notify` and string `text`.

Bind each tool contribution with `withWorkspace({ scheduler, timeZone, resolveAnchor })`. `createSchedulerPort` accepts workspace-scoped RoutineCommands, RoutineService, the actor, and the engine's `listRoutineOccurrences` function. In agent contexts pass `agentApprove` using the host’s existing exact-draft approval store. Provide a user-mode port for the page. Bind calendar store `publish` events through `bindReminderAnchors` with the workspace port’s `listAnchored`, `moveAnchored` and `cancelAnchored` callbacks, and register the calendar source if the host uses the calendar provider registry.

Use `readAgentPluginHtmlFragment` to load `ui/scheduler.html`. Call `mountScheduler({ root, invoke, rules }, { showRunLimits, locale, translate })` with the fragment, the user-mode tool invocation function, and the picker rules exported by `@jini-ai/ui/core`.

See [notification delivery](notify/README.md) for per-platform setup. Use `createSqliteRoutineAheadLedger` from the daemon’s SQLite routine subpath. For cooperative lease handover, set `RoutineServiceOptions.holderVersion` to a monotonically increasing app build number.

`showRunLimits: false` leaves out the "Run limits and spending" section and its auto-pay box (default: shown). The page then sends no limits or spending settings, so saved ones stay as they are.

Page text is English, with Spanish built in. `locale` (default: the nearest `lang` attribute) picks it and formats dates. `translate(key, locale)` replaces any text, keyed by the English wording; return `undefined` to keep the built-in text.

### Notify only for new matches

For a registered job that reports matches, save `delivery.notify: "new-match"` with its
delivery settings. The default `"always"` uses the handler's normal notice. A successful
handler can return `matches: [{ key, title, url? }]`, using a stable source ID for each key,
and an optional `notify.text` for the notice. When there are no new keys the run completes
without a notice. Failed runs keep their normal failure notice and leave the ledger alone.

The SQLite routine store retains the latest 2,000 reported keys per schedule. Older keys
can be reported again once they fall out of that window. Each result can return at most
200 matches with keys up to 512 characters. Delivery and channel selection remain host-owned.

The provided agent-run handler asks for a final JSON match report when this mode is selected.
It validates the report and hashes model-supplied keys before passing them to the ledger.
