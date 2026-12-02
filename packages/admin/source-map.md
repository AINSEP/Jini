# Admin extraction provenance

| Sheet | Destination | Source |
| --- | --- | --- |
| 107 | `src/security/react/live/Security.tsx` | Tovu `724ddc31a`, `apps/admin/src/features/security/Security.tsx:101–196` |
| 113 | `src/shell/lib/execution-settings-ledger.ts` | Tovu `724ddc31a`, `apps/admin/src/lib/execution-settings.ts:80–112,216–251,264–532`; host defaults and runtime binding retained |
| 115 | `src/react/settings/SettingsPageLayout.tsx` | Tovu `724ddc31a`, generic layout/tab/locale/About portions of `apps/admin/src/features/settings/SettingsUi.tsx:143–754`; tab bodies and host composition retained |

The existing Admin module-kit `SecurityPage` and Access Tokens UI remain available this wave. Sheet 107 adds the live slot-only shell with host-bound owner controls and domain panels. The owner requires a separate follow-up to retire the module-kit Access Tokens variant after the richer Integrations view is adopted.

## Tovu adm-other host assembly

The reusable assembly from Tovu's `AgentPlugins.tsx`, `Plugins.tsx`, `Providers.tsx`, and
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

The full reactive form/removal/tools rationale moved from Tovu's MCP panel binding to
`packages/mcp/src/react/external-mcp/ExternalMcpSettingsPanel.tsx`, beside the implementation it describes.
All new entries declare browser runtime metadata and explicit exports, including typesVersions.
Existing generic behavior suites remain in Jini; product bindings and integration tests stay in Tovu.
