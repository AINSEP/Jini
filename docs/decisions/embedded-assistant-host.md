# Share daemon run services between standalone and embedded hosts

**Status** Accepted.

## Decision

`@jini-ai/daemon` creates the registry and tool executor as a pair and binds agent executors to the caller's existing `RunLifecycle`. A feature can register tools after construction because the executor resolves registrations when invoked. The standalone server retains storage, journal, rehydration, tracing, native-runtime ownership, and feature activation. The planned embedded host instead creates its lifecycle over an injected event log and owns only its run orchestration and bridge listener.

The same credentials module and delegated route support both consumers. The standalone proxy keeps its existing policy. The embedded bridge opts into run-only authentication and enforces the target run at the matched route, not in a competing URL classifier. No server framework, product policy, or child supervision moves into daemon run services.

## Rollback

Before consumer adoption, revert the standalone wiring to its prior assembly without changing whether features or routes are activated. Retain the constructor-failure cleanup and matched-route binding if reverting the extraction alone. After adoption, revert the consumer's cutover and dependency changes together before removing a consumed export. Boot selection can be disabled independently. Do not run two app-wide hosts as a fallback or migrate the existing conversation file during rollback.
