Spec ID: SPEC-JINI-DESKTOP-HOST-ERRORS
Version: 3.0.0
Last Edited: 2026-12-01T00:00:00Z
Hash: sha256:e9dc7ffb5872acf87d3ced349d39658030a660b0235d392e57091d12177fa96f
spec_mode: reverse_spec


# Error Contract: desktop-host

## Exported error classes

| Class / code | Emission condition | Caller action |
|---|---|---|
| `RenderServiceError`, `timeout` | Explicit render deadline elapsed | Reduce work or change explicit deadline |
| `RenderServiceError`, `aborted` | Signal already aborted or aborts during rendering | Treat as cancellation; window is destroyed |
| `RenderServiceError`, `load-failed` | Native page capture, session reset or PNG-size failure | Inspect the host capture diagnostics |
| `RenderServiceError`, `not-implemented` | Missing native capture capability | Supply the required native capture operations |
| `RenderServiceError`, `navigation-blocked` | Off-origin URL or redirect | Capture only the permitted site origin |
| `NotImplementedError` from `/tauri` | Recent directories | Feature-detect/override provider before offering capability |

Constructors take one required object: `NotImplementedError({message})`, `RenderServiceError({message,code})`. Each sets its class name; only `RenderServiceError` has a package code. URL capture normalizes native failures into its typed error contract.

## Returned failures and transport errors

| Surface | Failure shape / condition | Caller action |
|---|---|---|
| Bridge validation/lookup | false/null; unavailable client becomes `web` | Hide native-only actions |
| Bridge action/update wrappers | `{ok:false,reason}` for absent bridge/extension or thrown/rejected action | Branch on `ok`; surface consumer wording |
| Single-instance claim | false after app quit | End second instance bootstrap |
| Config loading | Message-only `Error` for explicit missing/null config; JSON `SyntaxError` or native read failure | Correct config; no fallback after explicit failure |
| Sidecar launch | Native spawn/filesystem rejection | Correct binary/permissions and release host resources |
| Sidecar readiness | Message-only `Error` for observed early exit or exhausted loop budget | Inspect logs/probe; clean up launched process |
| Windows registry sync | false for non-Windows, blank version or query failure; update write rejection propagates | Skip false results; report rejected registry update |

Node sidecar launch currently leaves an opened log descriptor unclosed on spawn failure. Sidecar shutdown can resolve after a failed final exit wait; successful resolution does not prove process death. Consumers requiring stronger cleanup must supply another launcher/provider.

## Guards and injected errors

Invalid quit phase throws `TypeError`. Guest preload validation and toolchain name/path/comment guards throw message-only `Error`. Toolchain filesystem writes propagate original errors after best-effort temporary cleanup. Presence writes propagate; reads tolerate inaccessible/malformed records; liveness treats `EPERM` as alive. Bounds reads return null on failure; bounds writes propagate.

Voice now owns speech IPC. Speech registration rejects missing guard with host-owned `Error` and invalid sample budget with `RangeError`. Speech calls reject untrusted/missing frame with host-owned `Error`, invalid rate/oversized recording with `RangeError`, and malformed/nonfinite samples with `TypeError`. Trusted port failures return sanitized copy with an incident reference. Direct encoder helpers can emit native Buffer/allocation errors and are not guarded like IPC.

Compilation returns `{ok:false,error}` for missing compiler/nonzero status. Availability converts that to `{available:false,reason}`; transcription throws host-formatted `Error`. Malformed helper JSON/fields and recognition failure use host messages. Filesystem/process/cleanup errors can propagate, and scratch removal errors in `finally` can replace a recognition error. There is no package transcription code taxonomy; consumers own wording and logs.

## Sidecar lifecycle logging

Lifecycle-log append failure is swallowed after successful parent creation; parent creation can reject.

Sources: [render](../../src/render-service.ts), [capture](../../src/electron/electron-url-capture.ts), [sidecar](../../src/sidecar.ts), [speech](../../../voice/src/desktop/speech-ipc.ts).
