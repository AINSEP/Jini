# @jini-ai/computer-use

Desktop computer use under a control session that a person grants, with every call audited.

| Import | Runtime | Holds |
|---|---|---|
| `@jini-ai/computer-use` | universal | Contracts, driver port, grant policy, tool schemas, control session and service |
| `@jini-ai/computer-use/cua` | node | Driver over [Cua Driver](https://github.com/trycua/cua), its pinned release and installer |
| `@jini-ai/computer-use/sqlite` | node | Audit and settings ports on `node:sqlite` |
| `@jini-ai/computer-use/testing` | universal | Fake driver, fake ports, driver conformance checks |

## A host must restrict itself

**Pass a pattern that matches your own app in `restrictedApps`.** The package does not know your app's name.
Without that pattern, a person could grant control of the host application, and the AI running inside it
could then operate it. Patterns are tested against `"<identity> <name>"` and must not use the `g` or `y` flag.

## Use

```ts
import { createComputerUseService } from '@jini-ai/computer-use';
import { createCuaDriver, cuaProviderEntry, driverEnv } from '@jini-ai/computer-use/cua';
import { createSqliteComputerAudit, createSqliteComputerSettings } from '@jini-ai/computer-use/sqlite';

const service = createComputerUseService({
  enabled: () => featureEnabled(),
  changed: () => publishState(),
  activeChanged: (active) => toggleStopHotkey(active),
  granted: (appName) => rememberGrant(appName),
  authorize: ({ app, operation, caller }, run) => checkAgent({ app, operation, caller }, run),
  controls: { hotkey, show, approveClipboard },
  audit: createSqliteComputerAudit(db),
  settings: createSqliteComputerSettings(db, 'computer-use'),
  openProvider: async () => createCuaDriver({ env: driverEnv(process.env) }),
}, {
  providers: [cuaProviderEntry],
  restrictedApps: [/invalid\.example\.myhost|My Host/iu],
});
```

A person starts control with `listApps()` then `start(appIds)`. `run(operation, input, signal, context)` performs
one `computerTools` operation. Without a session, or without `controls`, every operation except `capabilities`
throws `ComputerUseRefusal` (code `HUMAN_REQUIRED`); match on the code.

`authorize` is called whenever `context.caller` is present and the call names a granted app. Call `run` without a
`caller` for calls that need no check.

A chat host passes `context.run = { id, signal }` on each call. The first scoped call reserves
the active control session for that run. Abort the same lifetime signal when the chat run finishes
or is cancelled. A tool-call cancellation only cancels that call. The user can still stop control
at any time.

## Limits

One operation at a time. Control stops after five idle minutes, on a protected screen, on a drag or handoff
proposal, and when input cannot be verified. Input needs a fresh snapshot and a thumbnail that was recorded first.

`click` accepts buttons, checkboxes, menu items, text fields, rows, cells, radio buttons, tabs and list items in
native windows. A button, checkbox or menu item whose name says it deletes, spends money, sends or publishes is
refused, because the package has no way to ask for an approval card for one control; so is an unnamed button or menu
item, and an OK or Yes button in a window whose text asks about such an action. A refused click sends nothing and
control continues. These checks read English names only. Sign-in buttons need no extra prompt.
