---
"@jini-ai/observability": patch
"@jini-ai/core": patch
"@jini-ai/provider-plugins": patch
"@jini-ai/cms": patch
"@jini-ai/admin": patch
"@jini-ai/agent-plugins": patch
---

A self-test of error saving replaces the test-error action. It saves one made-up error holding a made-up
secret and email, reads it back by its error ID, checks the masking and sends nothing outside this machine.
The marked row is left out of error lists, counts and export. `createObservabilityServer` offers it as
`selfTest`, and `ObservabilityReader` has a new optional `readError`.

Hosts must change their wiring:

- The tool `observability_send_test_error` is now `observability_run_self_test`, and takes `runSelfTest`
  instead of `sendTelemetryTest`.
- The route `POST .../system/observability/test-error` is now `.../system/observability/self-test`
  (`observabilitySelfTestRoute`, dependency `runSelfTest`), and the status flag is `canRunSelfTest`.
- The admin screen's API, port and types are renamed to match.

`createTelemetryTestProbe` is still exported for a host that wants to check its outside providers.
