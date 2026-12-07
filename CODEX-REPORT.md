# Optional dependency audit

## Done

- `.github/workflows/ci.yml` runs the packed-install check on Ubuntu 24.04. `scripts/check-packed-install.ts` and `scripts/lib/packed-install-*` npm-pack publishable workspace packages and install each candidate as the only root request in a disposable directory outside the checkout. Workspace locators point at candidate archives without adding dependencies or installing optional peers explicitly.
- The probe exercises public runtime specifiers, including concrete wildcard matches, JSON, and explicit CommonJS conditions. Non-JavaScript assets and documented plugin payload folders must resolve to packed files. The latter contain host-loaded scripts rather than library entry points. Only an absent, declared optional peer documented for the exact opt-in export can excuse an import failure.
- Promoted small libraries and all six named Jini-on-Jini peers. Updated the lockfile, install documentation, changelogs, and one patch-only changeset.
- The existing plugin guard checks the distribution export targets and both provider catalog paths against the package version. The CI job checks source paths before the build can regenerate a stale catalog.
- Red assertions were written first in `packed-install.test.ts` (standalone export inventory and exact optional-peer admission), `optional-peer-contract.test.ts` (required install metadata), and `plugin-package-gates.test.ts` (version drift in each of the three files). Per the task, no tests or package builds or installs ran locally.

## Design decisions and follow-ups

- No new native boundaries were needed. Sharp, Argon2, PTY, and sandbox implementations already sit behind their respective ports and separate public entries. The existing server/media compatibility entries remain intact. Shiki, GrapesJS, and Excalidraw remain opt-in.
- Four install-only edge approvals implement the owner's named promotions without widening allowed imports. Removed the four superseded optional manifest debt rows. `injection-exceptions.q2.test.ts` protects that scope.
- Canvas → UI and Admin → Agentic stay peer-only under the reviewed same-layer constraints. Neither is one of the six requested promotions. React and database drivers remain optional where previously optional. A required UI dependency can still bring in React as its own required peer through npm.
- Cloud CI is the first full packed execution. Fix any newly exposed package or undocumented opt-in boundary at its owner rather than adding exceptions to the guard. The smoke check proves loading, not invocation of host-injected or deferred adapters.

## Local static gates

Complexity, hooks, size, why-comments, and log-safety passed. The error gate exited successfully in warning mode. The final drift run no longer reported any install-edge drift. It remained blocked by an untracked retired SQLite directory and the checkout's stale core runtime missing `timeStartupWork`. No baselines were changed to hide either result.

## Peer decisions

| Package | Peer | Decision | Why |
| --- | --- | --- | --- |
| admin | `@jini-ai/agentic` | Keep optional | The approved same-layer peer entry is only for sidebar commands. |
| admin | `react` | Keep optional | Host-selected React runtime for UI entries. |
| admin | `react-dom` | Keep optional | Host-selected React runtime for UI entries. |
| agent-plugins | `@cfworker/json-schema` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| agent-plugins | `react` | Keep optional | Host-selected React runtime for UI entries. |
| agent-plugins | `semver` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| agent-plugins | `yauzl` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| agentic | `@jini-ai/protocol` | Dependency | Public runtime or declaration dependency. No published dependency cycle. |
| agentic | `react` | Keep optional | Host-selected React runtime for UI entries. |
| canvas | `@excalidraw/excalidraw` | Optional adapter | Heavy implementation stays in its renderer or editor adapter subpath. |
| canvas | `@jini-ai/ui` | Keep optional | The approved same-layer peer entry is only for Canvas theme/render helpers. |
| canvas | `grapesjs` | Optional adapter | Heavy implementation stays in its renderer or editor adapter subpath. |
| canvas | `html2canvas-pro` | Keep optional | Hosts opt into the browser screenshot adapter. |
| canvas | `kysely` | Keep optional | Host-selected SQL adapter, not used by the neutral entry. |
| canvas | `parse5` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| canvas | `react` | Keep optional | Host-selected React runtime for UI entries. |
| canvas | `react-dom` | Keep optional | Host-selected React runtime for UI entries. |
| capability-providers | `ws` | Dependency | Stock Node-only adapter owns this dependency. |
| chat | `@electric-sql/pglite` | Keep optional | Host-selected database driver behind the storage/kernel boundary. |
| chat | `@jini-ai/agent-runtime` | Dependency | Public runtime or declaration dependency. No published dependency cycle. |
| chat | `@jini-ai/ui` | Dependency | Public runtime or declaration dependency. No published dependency cycle. |
| chat | `@mcp-ui/client` | Keep optional | Host chooses whether to use the MCP UI renderer. |
| chat | `@radix-ui/react-checkbox` | Keep optional | Host chooses this UI adapter or widget family. |
| chat | `@radix-ui/react-label` | Keep optional | Host chooses this UI adapter or widget family. |
| chat | `@radix-ui/react-radio-group` | Keep optional | Host chooses this UI adapter or widget family. |
| chat | `@radix-ui/react-select` | Keep optional | Host chooses this UI adapter or widget family. |
| chat | `@radix-ui/react-slot` | Keep optional | Host chooses this UI adapter or widget family. |
| chat | `better-sqlite3` | Keep optional | Host-selected database driver behind the storage/kernel boundary. |
| chat | `pg` | Keep optional | Host-selected database driver behind the storage/kernel boundary. |
| chat | `react` | Keep optional | Host-selected React runtime for UI entries. |
| chat | `react-dom` | Keep optional | Host-selected React runtime for UI entries. |
| cms | `@cfworker/json-schema` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| cms | `dompurify` | Dependency | Stock Node-only adapter owns this dependency. |
| cms | `express` | Keep optional | Host-selected HTTP framework for the Express adapter. |
| cms | `jsdom` | Dependency | Stock Node-only adapter owns this dependency. |
| cms | `kysely` | Keep optional | Host-selected SQL adapter, not used by the neutral entry. |
| cms | `react` | Keep optional | Host-selected React runtime for UI entries. |
| cms | `react-dom` | Keep optional | Host-selected React runtime for UI entries. |
| cms | `sharp` | Optional adapter | The Node media adapter implements the existing ImageTransformerPort. |
| commerce | `express` | Keep optional | Host-selected HTTP framework for the Express adapter. |
| commerce | `kysely` | Keep optional | Host-selected SQL adapter, not used by the neutral entry. |
| commerce | `react` | Keep optional | Host-selected React runtime for UI entries. |
| cookie-consent | `kysely` | Keep optional | Host-selected SQL adapter, not used by the neutral entry. |
| cookie-consent | `react` | Keep optional | Host-selected React runtime for UI entries. |
| daemon | `@electric-sql/pglite` | Keep optional | Host-selected database driver behind the storage/kernel boundary. |
| daemon | `better-sqlite3` | Keep optional | Host-selected database driver behind the storage/kernel boundary. |
| daemon | `pg` | Keep optional | Host-selected database driver behind the storage/kernel boundary. |
| db | `@electric-sql/pglite` | Keep optional | Host-selected database driver behind the storage/kernel boundary. |
| db | `better-sqlite3` | Keep optional | Host-selected database driver behind the storage/kernel boundary. |
| db | `pg` | Keep optional | Host-selected database driver behind the storage/kernel boundary. |
| db | `react` | Keep optional | Host-selected React runtime for UI entries. |
| db | `react-dom` | Keep optional | Host-selected React runtime for UI entries. |
| devops | `electron` | Keep optional | Host chooses Electron for the desktop or native entry. |
| devops | `parse5` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| devops | `react` | Keep optional | Host-selected React runtime for UI entries. |
| devops | `typescript` | Keep optional | Injected tooling/compiler adapter, not a library default. |
| devops | `undici` | Keep optional | Host opts into the tooling HTTP adapter. |
| diagnostics | `kysely` | Keep optional | Host-selected SQL adapter, not used by the neutral entry. |
| diagnostics | `parse5` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| file-processor | `docx` | Keep optional | A host installs only the document-format adapter it uses. |
| file-processor | `exceljs` | Keep optional | A host installs only the document-format adapter it uses. |
| file-processor | `mammoth` | Keep optional | A host installs only the document-format adapter it uses. |
| file-processor | `pdf-lib` | Keep optional | A host installs only the document-format adapter it uses. |
| file-processor | `pptxgenjs` | Keep optional | A host installs only the document-format adapter it uses. |
| file-processor | `unpdf` | Keep optional | A host installs only the document-format adapter it uses. |
| file-processor | `yauzl` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| integrations | `@jini-ai/platform` | Dependency | Public runtime or declaration dependency. No published dependency cycle. |
| integrations | `better-sqlite3` | Keep optional | Host-selected database driver behind the storage/kernel boundary. |
| integrations | `kysely` | Keep optional | Host-selected SQL adapter, not used by the neutral entry. |
| integrations | `react` | Keep optional | Host-selected React runtime for UI entries. |
| integrations | `react-dom` | Keep optional | Host-selected React runtime for UI entries. |
| integrations | `typescript` | Keep optional | Injected tooling/compiler adapter, not a library default. |
| mcp | `kysely` | Keep optional | Host-selected SQL adapter, not used by the neutral entry. |
| mcp | `react` | Keep optional | Host-selected React runtime for UI entries. |
| platform | `hast-util-from-parse5` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| platform | `hast-util-to-mdast` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| platform | `kysely` | Keep optional | Host-selected SQL adapter, not used by the neutral entry. |
| platform | `mdast-util-gfm-table` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| platform | `mdast-util-to-markdown` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| platform | `parse5` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| plugins | `kysely` | Keep optional | Host-selected SQL adapter, not used by the neutral entry. |
| plugins | `react` | Keep optional | Host-selected React runtime for UI entries. |
| plugins | `semver` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| registry | `better-sqlite3` | Keep optional | Host-selected database driver behind the storage/kernel boundary. |
| sandbox | `@e2b/code-interpreter` | Optional adapter | The /e2b adapter already implements SandboxProviderPort. |
| search | `kysely` | Keep optional | Host-selected SQL adapter, not used by the neutral entry. |
| server | `@jini-ai/chat` | Dependency | Public runtime or declaration dependency. No published dependency cycle. |
| server | `better-sqlite3` | Keep optional | Host-selected database driver behind the storage/kernel boundary. |
| server | `node-pty` | Optional adapter | The dedicated Node PTY adapter supplies the existing terminal port. |
| theming | `react` | Keep optional | Host-selected React runtime for UI entries. |
| ui | `@dnd-kit/core` | Keep optional | Host chooses this UI adapter or widget family. |
| ui | `@dnd-kit/sortable` | Keep optional | Host chooses this UI adapter or widget family. |
| ui | `@dnd-kit/utilities` | Keep optional | Host chooses this UI adapter or widget family. |
| ui | `@mcp-ui/client` | Keep optional | Host chooses whether to use the MCP UI renderer. |
| ui | `@radix-ui/react-checkbox` | Keep optional | Host chooses this UI adapter or widget family. |
| ui | `@radix-ui/react-label` | Keep optional | Host chooses this UI adapter or widget family. |
| ui | `@radix-ui/react-radio-group` | Keep optional | Host chooses this UI adapter or widget family. |
| ui | `@radix-ui/react-select` | Keep optional | Host chooses this UI adapter or widget family. |
| ui | `@radix-ui/react-slot` | Keep optional | Host chooses this UI adapter or widget family. |
| ui | `@tanstack/react-query` | Keep optional | Host opts into the TanStack adapter. |
| ui | `class-variance-authority` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| ui | `clsx` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| ui | `parse5` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| ui | `shiki` | Optional adapter | Heavy implementation stays in its renderer or editor adapter subpath. |
| ui | `tailwind-merge` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| ui | `zod` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| user-management | `@jini-ai/ui-kit` | Dependency | Public runtime or declaration dependency. No published dependency cycle. |
| user-management | `argon2` | Optional adapter | The server adapter implements PasswordHasherPort. The main entry stays neutral. |
| user-management | `kysely` | Keep optional | Host-selected SQL adapter, not used by the neutral entry. |
| user-management | `react` | Keep optional | Host-selected React runtime for UI entries. |
| user-management | `react-dom` | Keep optional | Host-selected React runtime for UI entries. |
| vibecoding | `parse5` | Dependency | Stock package code owns this library. Hosts no longer supply it. |
| vibecoding | `react` | Keep optional | Host-selected React runtime for UI entries. |
| voice | `electron` | Keep optional | Host chooses Electron for the desktop or native entry. |
| voice | `react` | Keep optional | Host-selected React runtime for UI entries. |
