# Execution-config extraction rationale

Paths below are relative to `packages/admin/src/shell/components/AssistantDock/`.

`hooks/execution-config.hooks.ts` owns the dock's execution state/effects separately from
`AssistantDock.tsx`. Rejected config and credential loads, discovery failures, and mode/model
writes racing late reads can therefore be asserted with `renderHook` and injected ports instead
of requiring a full dock mount. `AssistantDock.binding.tsx` composes the state hook and pane;
`AssistantDock.tsx` renders the state returned by that hook.

`hooks/execution-config-ledger.hooks.ts` keeps the config in a ref for fresh dispatch-time reads.
Local-write counts and refresh generations fence late responses so an older GET cannot overwrite
a picker choice or a newer refresh. A failed notification refresh invalidates cached freshness;
first send awaits the current read and propagates its rejection instead of silently using a stale
selection. See `hooks/__tests__/execution-ledger.refresh-fences.unit.test.tsx`.

Pure decisions remain directly testable: message-refresh deduplication lives in
`hooks/messages-change.hooks.ts`, per-run context in `hooks/run-context.hooks.ts`, and composer
selection resolution in `../../../screens/plugins/resolve-composer-discovery-outcome.ts`. Hook tests exercise
these implementations; dock wiring tests inject hooks to isolate markup and composition.

DOM, browser and IO collaborators are explicit host ports or injectable hooks in
`AssistantDock.state.hooks.ts` and `AssistantDock.binding.tsx`. This includes transport creation,
attachment upload, runtime inventory, daemon prewarm and voice-input policy. The activation
callback is supplied by the host and shared by prewarm and first send, so shared code chooses
neither a product route nor a product's voice policy. Pure derivations and local-state hooks
retain their own exports and can also be replaced through binding options when wiring is tested.

Host-specific extraction history is retained alongside the host's AssistantDock binding.
