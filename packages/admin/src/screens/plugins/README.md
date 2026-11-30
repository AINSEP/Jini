# screens/plugins

The site (CMS/runtime) Plugins screen's wire types, API client, ports and small hooks. Agent
Plugins live separately in `../../agent-plugins/`; nothing here duplicates that module.

`Plugins` has one Installed management list plus Add a plugin and Marketplace tabs. Installed
retains on and off packages, shows a switch for every row, and labels built-ins using the existing
translated product-name copy. Invalid/incompatible off packages have disabled switches but remain
inspectable and removable. An enabled invalid package can still be turned off.

Only site-installed packages expose Remove, through the existing named confirmation and Trash
port. Enabled packages must first be switched off; the server remains responsible for checking
other workspaces. Shipped packages have no remove control. `?tab=downloaded` falls back to
Installed; the legacy panel exports and injected icon slot remain for compatibility.

## Wiring

What the host injects for each module:

- `api/plugins-api.ts` — `createPluginsApi({ request, workspaceId })`: the host's authenticated
  admin `request` and the workspace id every `/workspaces/<id>/plugins` path is scoped under. The
  host builds one singleton (`pluginsApi`) and every caller reads it.
- `api/plugins-api.types.ts` — provider-settings wire types only; nothing injected. The plugin row, the
  package-files envelope and the install conflict come from Core's `contracts/site` declarations.
- `hooks/plugins-port.hooks.ts`, `hooks/plugin-install-port.hooks.ts`,
  `hooks/agent-plugin-memory-port.hooks.ts` — port interfaces; the host implements them over its
  own API clients and passes the implementation to the hooks that consume them.
- `hooks/use-plugin-row-focus.hooks.ts` — the host passes `focused` and, as the required
  `summarySelector`, the CSS selector of its row's summary button; it attaches the returned ref to
  its `<li>`.
- `PluginProviderSettingField.hooks.ts` — nothing injected; the host field passes the
  `field`, `value` and `onChange` it renders.
- `selected-skills.ts` — pure composer-skill selection rules; nothing injected.

`createPluginsApi`'s `listPlugins` returns Core's `AdminPluginDto` rows
(`@jini-ai/core/contracts/site/cms-plugins`), the same declaration the server routes serialize, and
`getPluginFiles` returns its `AdminPluginFilesEnvelope`; a row from a server predating `conflicts`
gets an empty list at that client boundary. `src/core/ports/plugins.ts`'s `AdminPlugin` is the
narrower, readonly port-level view for the extensions port; the two are different types on purpose.
