# Development fault tool

Compose this in a development host's normal tool registry. The source lives outside the published
packages. Inject the host's authorization policy, local observability recorder and incident reader.
The tool requests visible confirmation and accepts only a scenario name.

```ts
const registrations = buildDevelopmentFaultTools({
  faults: createIsolatedFaultFixtures(),
  authorize: developmentToolPolicy,
  reportError: localRecorder.reportError,
  readError: localReader.readError,
});
```

The fixture port exercises a throw, an interrupted stream, a failed launch, a child exiting
abnormally, a memory-only SQLite database reaching its page limit, a simulated collector refusal,
a synthetic page error event and a bounded slow call. Each adapter reports through the supplied
callback, which uses the local error self-test marker and a fresh incident reference. The tool reads
the incident back through the supplied reader to confirm it was saved. The fixtures use a disposable
child, a memory-only database and local stand-ins for the external boundaries.

A development host can inject its own isolated adapters for the same scenario names. Use the
supplied `report` callback at the boundary where the adapter observes the failure, and honor the
call's abort signal. Register only fixture adapters available in that development build.
