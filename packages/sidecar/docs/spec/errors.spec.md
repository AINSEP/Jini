Spec ID: SPEC-JINI-SIDECAR-ERRORS
Version: 2.0.0
Last Edited: 2026-10-03T04:10:53Z
Hash: sha256:beaaaae9e6fd95998e3e78fa14bda1bd632c924e2aec4ae5dc3df339de9b2d09
spec_mode: reverse_spec

# Error Contract: sidecar

## Error mapping and caller action

No package-specific error class is exported. Most operations throw/reject `Error`, `RangeError`, or native Node errors; do not invent machine codes for message-only failures.

| Surface / class or code | Condition | Caller action |
|---|---|---|
| Path helpers / `Error` | Invalid project/data root, or simple filename | Correct configuration before retry |
| Descriptor normalizers / caller-defined error | Invalid app, source, namespace or stamp | Handle the descriptor's validation contract |
| Port allocation / `Error` | Invalid integer, reservation conflict, bind failure or 20 dynamic conflicts | Correct port or choose another; no stable package code |
| JSON write/remove / native error | Permissions, path collision, unavailable filesystem | Handle native `code`; provision writable isolated paths |
| Respawn factory / `RangeError` | Empty/nonfinite/negative delays; nonpositive/nonfinite window; nonpositive or unsafe-integer thresholds | Correct options |
| Supervisor factory / `RangeError` | Negative/nonfinite on-demand cooldown | Correct options |
| Supervisor action result / `{ok:false, reason}` | Terminal shutdown or on-demand cooldown | Respect terminal state or wait; no exception |
| Supervisor failure reporter / message | Spawn/stop failure, unexpected exit or policy give-up | Surface reason; manually recover only if host policy permits |
| Node termination / `Error` | Process tree still has remaining PIDs | Report failed cleanup; do not assume replacement is safe |

Injected scheduler/classifier/logger/reporter/cancellation failures are not generally normalized; their errors can escape synchronous supervisor calls or asynchronous event callbacks. Supply ports that do not throw during lifecycle reporting.

## Non-throwing absence

`readJsonFile` returns `null` on any read/parse failure. `readLiveDaemonRegistryRecord` returns `null` for invalid/stale records. Liveness returns false for invalid PID/unconfirmed existence, true on `EPERM`. These are absence signals, not detailed diagnostics. `removeFile` ignores missing paths only; it is not an all-errors-swallowing remover.

Sources: [paths](../../src/paths.ts), [port](../../src/port.ts), [policy](../../src/supervision/respawn-policy.ts), [supervisor](../../src/supervision/supervisor.ts).
