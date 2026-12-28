# How to create an admin module

An admin module is a feature package that a host registers with its admin shell. It is split in two:
a descriptor that is plain data, and views that the host binds to its own renderer.
`packages/admin/src/redirects` is a complete example to copy.

## 1. Declare ports and the descriptor

`@jini-ai/core/contracts/admin-module` is the only import the descriptor needs. It is pure: no
React, no I/O.

```ts
import { adminPort, defineAdminModule } from '@jini-ai/core/contracts/admin-module';

export interface NotesPort {
  list(required: Record<string, never>): Promise<readonly string[]>;
}

export const notesModule = defineAdminModule({
  id: 'notes',
  requires: { notesApi: adminPort<NotesPort>({ id: 'notes.api' }) },
  pages: {
    list: {
      path: '/notes',
      label: 'Notes',
      permissions: ['notes.read'],
      tabs: { all: { label: 'All notes' } },
    },
  },
});
```

- `requires` ports must be supplied by the host or another module. `optional` ports may be absent;
  a tab that lists an absent optional port is hidden, and `describe()` says why.
- `provides` and `factories` let one module build a port that others use. Factories run in
  dependency order, and receive only the ports the module declares.
- A page or tab is visible only when the user holds all of its `permissions`. This is display
  gating: the server must still authorize every change.

## 2. Keep behaviour outside the views

Put the port interfaces in `ports.ts`, pure rules in `rules.ts`, and state in `controllers/`.
Provide an in-memory adapter and a conformance suite, so a host can test its own adapter.

## 3. Bind the views

The module states the renderer contract (`AdminModuleUi`) and the host injects the implementation.
The module imports no renderer implementation and no host copy.

```ts
import type { AdminInstance, AdminModuleUi } from '@jini-ai/core/contracts/admin-module';

type ModuleUi<Page, Tab> = AdminModuleUi<Page, Tab, ComponentType<{ admin: AdminInstance; children: ReactNode }>>;

export function notes<Page, Tab>({ ui }: { ui: ModuleUi<Page, Tab> }) {
  const react = ui.bindReact({
    module: notesModule,
    views: { list: { page: () => import('./NotesPage.js'), tabs: { all: () => import('./AllNotes.js') } } },
  });
  return Object.assign({ ...notesModule }, { react });
}
```

Each view module has a default export, and is loaded only when it is shown.

## 4. Register it in a host

```ts
import { createAdmin } from '@jini-ai/admin/core/module';

const admin = createAdmin(
  { modules: [notesModule], ports: { notesApi } },
  { permissions: ['notes.read'] },
);
```

`createAdmin` checks the whole module list before any factory runs, and reports every problem at
once: missing or unknown ports, duplicate modules or routes, unknown tabs and provider cycles.
Use `omit` to drop a tab and `overrides` to replace a module's provider with the host's own.
Wrap the module's views in its `react.Provider` with this `admin` instance.

## 5. Ship it

Add the export subpaths to the package's `package.json`, then update `CAPABILITIES.md` and
`CAPABILITIES-INDEX.md` in the same pull request (`pnpm guard` checks this).
