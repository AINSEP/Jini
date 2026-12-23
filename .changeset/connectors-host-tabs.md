---
"@jini-ai/connectors": minor
---

The connector page takes host `tabs`, a replacement card, card and header actions, optional label keys and a `./react/styles.css` stylesheet. The default tab lists added connectors (with on/off when the installer implements `setEnabled`, which the MCP federation installer now does) and offers one Add connector dialog with a single search box. Breaking: `ConnectorsPage` needs `kit={{ Dialog, Switch }}` (or `kit` in the `ConnectorUiProvider` ports) and `AddConnectorDialog` needs `kit={{ Dialog }}`; `@jini-ai/ui-kit/react` supplies both.

Hosts can also drop the header (`chrome="panel"`), control the tab (`tabId`), highlight a connection (`targetServerId`), pass a `scopeId` to the installer, translate failures (`errorText`), add content above the list (`slots.beforeList`), check typed addresses (`checkUrl`), and see which connector finished signing in. Sign-in failures keep their `OAUTH_*` code.


`createMcpFederationInstaller` takes `redirectUri({ serverId })`; redirect-based OAuth sign-in could not start from the installer without it.
