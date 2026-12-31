# Admin extraction provenance

| Sheet | Destination | Source |
| --- | --- | --- |
| 107 | `src/security/react/live/Security.tsx` | CMS host `724ddc31a`, `apps/admin/src/features/security/Security.tsx:101–196` |
| 113 | `src/shell/lib/execution-settings-ledger.ts` | CMS host `724ddc31a`, `apps/admin/src/lib/execution-settings.ts:80–112,216–251,264–532`; host defaults and runtime binding retained |
| 115 | `src/react/settings/SettingsPageLayout.tsx` | CMS host `724ddc31a`, generic layout/tab/locale/About portions of `apps/admin/src/features/settings/SettingsUi.tsx:143–754`; tab bodies and host composition retained |

The existing Admin module-kit `SecurityPage` and Access Tokens UI remain available this wave. Sheet 107 adds the live slot-only shell with host-bound owner controls and domain panels. The owner requires a separate follow-up to retire the module-kit Access Tokens variant after the richer Integrations view is adopted.

## CMS host adm-other assembly

The reusable assembly from the CMS host's `AgentPlugins.tsx`, `Plugins.tsx`, `Providers.tsx`, and
`ExternalMcpSettingsPanel.tsx` now lives in these entries. No screen, controller, or rule is duplicated:

- `src/screens/plugins/agent-plugins-binding.tsx`: selects this package's plugin rows, dialogs and
  hooks, and wraps the injected details modal with this package's details kit. The host still supplies
  its surface-frame hook (including its theme-token map), list/memory/details hooks, ports, and copy.
- `src/screens/plugins/plugins-binding.ts`: selects plugin rows, icons and dialogs and derives the
  matching screen rule functions from the supplied rules instance. Provider settings and navigation
  remain host-injected.
- `src/screens/providers/providers-binding.tsx`: binds this package's Always Allow panel and tab
  navigation, retaining injected source, theme, webhook, and MCP-server pieces.
- `src/screens/settings/external-mcp-settings-binding.ts`: assembles this package's MCP dialogs,
  hook references and rules; the host passes MCP implementations and UI primitives as ports.

The full reactive form/removal/tools rationale moved from the CMS host's MCP panel binding to
`packages/mcp/src/react/external-mcp/ExternalMcpSettingsPanel.tsx`, beside the implementation it describes.
All new entries declare browser runtime metadata and explicit exports, including typesVersions.
Existing generic behavior suites remain in Jini; product bindings and integration tests stay in the CMS host.

## Posts list host-wrapper retirement (adm-posts)

The reusable Posts screen and controller were already present at
`src/posts/Posts.tsx` (`bindPosts`, `Posts`, `postsListNotice`) and
`src/posts/hooks/use-posts.hooks.ts` (`bindPostsHooks`, `usePosts`, `usePostRowMenuHandleMap`).
This pass reuses those implementations and their existing browser exports instead of duplicating them.
The host deletes `apps/admin/src/features/posts/Posts.tsx` and
`apps/admin/src/features/posts/hooks/use-posts.hooks.ts`; only composition remains in its
feature entry point and existing host dependency module.

Four portable notice cases move from the host's `Posts.unit.test.tsx` into
`src/posts/__tests__/posts-list-notice.unit.test.tsx`. Two direct row-handle hook cases move
from the host's `use-posts.unit.test.ts` into
`src/posts/__tests__/post-row-menu-handle-map.unit.test.ts`, with handle policy supplied
through the existing injection seam. Host route, locale, transport/ApiError, and full-kit
integration cases remain with the host. No new runtime entry or production export is introduced.
The two reused subpaths gain missing exact `typesVersions` mappings to match their existing exports.

## Dock host composition

`src/shell/components/AssistantDock/AssistantDock.binding.tsx` owns the reusable composition of the existing dock state, chat pane, cleanup header, and admin defaults. Hosts inject external chat components and all product IO, policy, translations, and identity. Existing component props and binding options can replace hooks. The state/effects extraction rationale is preserved in `src/shell/components/AssistantDock/execution-config-extraction-notes.md`.

AssistantDock forwards the shared assistant chat client's fork action and
displays its coded errors. A host-supplied fork handler takes precedence.
