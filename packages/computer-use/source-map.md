# Source map: `@jini-ai/computer-use`

Extracted from a host application. Behaviour was moved, not improved.

| Here | Origin |
|---|---|
| `contracts.ts`, `policy.ts`, `tools.ts` | The host's computer-use contracts, safety policy and tool table |
| `session.ts`, `session-state.ts`, `dispatch.ts`, `window-read.ts`, `element-action.ts`, `wait.ts` | Its audited control session, split by concern; check order unchanged |
| `service.ts`, `login-fill.ts`, `ports.ts` | Its main-process host, without the desktop shell |
| `sqlite/` | Its audit and settings persistence, same table and column names |
| `cua/` | Its Cua Driver provider, MCP client and runtime installer |

## Required before a host application switches to this package

- **The driver must be an `OperationPort`** (verdict item A3). Version 1 ships a plain throwing
  `ComputerUseDriver` plus `ComputerUsePorts.openProvider`. Do not switch a host over until this is done.
- The host passes its own app in `restrictedApps`; the source hard-coded it in the policy.
- The host maps `ComputerUseRefusal` (`HUMAN_REQUIRED`) to its own refusal type.
- The host's `authorize` receives every call that has a `caller`, so calls needing no check must omit it.
- The host passes its stored plugin key to `createSqliteComputerSettings`.
- Any copy of the driver that a host's agent plugin still carries is a duplicate; it is not changed here.

## Behaviour changes

- `wait_for` checks for a protected screen on every poll (its own commit).
- Label waiting is done by the session with `snapshot` polls, not by the driver.
- The five driver input methods are one `act(window, action)`; `drag` carries a `to` point.
- `start` validates the selection (1 to 12 ids of 1 to 128 characters), which the host's IPC layer did before.
- The installer throws on a platform with no pinned release.

## Kept on purpose, though odd (for the later policy change)

- `loginView` runs before the protected-screen check, and that call records no thumbnail.
- The element re-check matches by index in the tree, then compares depth, role, label and description.
- A failed thumbnail capture is tolerated only for `snapshot` and `wait_for`.
- `capabilities` is neither audited nor held behind the one-operation lock.
- The app-name check against protected terms is not NFKC-normalised, unlike the screen checks.
- The idle timer is unreferenced only where the runtime offers `unref`.
- The `drag` capability is not checked, because `drag` only ever hands off.
- The pinned Windows x64 checksum in `cua/runtime.ts` is 63 hex characters, one short of a SHA-256, so that
  install fails verification. It was copied unchanged; verify it against the upstream release before fixing.

## Not moved

Desktop shell bindings (banner window, stop hotkey, IPC), React UI, and the agent plugin.
