# Code-plugin lifecycle

The lifecycle facade owns install, enable, update, and uninstall. It already
loads trusted contributions and stores activation state. Use that facade as
the durable authority for code plugins. A host that needs runtime lifecycle
hooks should use the following contract.

| Phase | Host responsibility |
| --- | --- |
| Prepare | Resolve declared dependencies and validate the candidate's host compatibility and settings before changing the active revision |
| Start | Create a runtime for the candidate revision and register its contributions under a revocable scope |
| Commit | Persist the active revision only after required contributions are ready |
| Stop | Revoke contribution handles, stop accepting work, drain or cancel in-flight tasks, and release the runtime |
| Recover | Reconcile durable activation with live runtime state and retry cleanup by revision |

Resolve required dependencies before starting the plugin. Start dependencies
before dependents and stop in reverse order. Refuse missing versions or
cycles before changing activation. Treat dependencies absent from an older
manifest as an empty list. Failed candidate startup should revoke only that
candidate's handles. Keep the previous revision available during an update
until the activation commit succeeds. Run reconciliation under the same
scope lock used for activation.

Plugins default to enabled. Persist explicit overrides in the activation
store. Validate settings before starting a candidate and keep credentials
in the host vault. Use documented host extension points for tool, provider,
and service registration. A runtime contribution's handle must belong to
the revision and scope that registered it.

The existing trusted module loader runs in the host process and shares
its authority. Hosts that require an isolation boundary need a separate
process with an explicit message protocol and scoped resource bindings.
A worker's exit or loss of its connection should revoke its contribution
handles and preserve a recovery record. Runtime isolation and dependency
declarations require host integration and compatibility fixtures.

Report phase, revision, elapsed time, and stable outcome codes through the
host's diagnostic sink. Leave settings values, credentials, and arbitrary
plugin error text out of those events. Test failed starts, repeated stops,
cyclic dependencies, restart during an update, and stale registrations
from a replaced revision.
