# ServerRestartingBanner

A thin top-centre status pill while the host's API server is restarting or unreachable; hidden while it
answers. Logic: `hooks/use-server-connection-status.hooks.ts` (`useServerConnectionBanner`, which observes the injected store). Styles: `server-restarting-banner.css` (`jini-server-restarting-banner`,
plus a `--<status>` modifier).

## Wiring

- **Needs injected (required props):** `reconnect: ServerConnectionStatusPort` (`subscribe`,
  `getStatus` — the host's one reconnect store), `useServerConnectionBannerHook`, and
  `text: ServerConnectionBannerText` (host copy per
  `ServerConnectionStatus`; `null` hides the banner, and the copy may name the product).
- **Needs mounted:** the host imports the stylesheet subpath. Theme tokens used: `--warning-bg`,
  `--warning`, `--jini-panel-shadow-banner`.
- **Provides:** `ServerRestartingBanner`, `useServerConnectionBanner`,
  `ServerConnectionStatusPort`, `ServerConnectionBannerText`. The status type is owned by
  `@jini-ai/admin/browser/server-reconnect`.
- **Never imports:** the host's reconnect store or request layer, product copy, or host theme CSS.

```tsx
import "@jini-ai/admin/shell/components/ServerRestartingBanner/server-restarting-banner.css";
import { ServerRestartingBanner } from "@jini-ai/admin/shell/components/ServerRestartingBanner/ServerRestartingBanner";
import { useServerConnectionBanner } from "@jini-ai/admin/shell/components/ServerRestartingBanner/hooks/use-server-connection-status.hooks";
import { serverReconnect } from "./lib/server-reconnect";

const BANNER_TEXT = { online: null, reconnecting: "Server restarting… reconnecting.", unreachable: "Can't reach the server." };

export function HostRestartBanner() {
  return <ServerRestartingBanner reconnect={serverReconnect} text={BANNER_TEXT} useServerConnectionBannerHook={useServerConnectionBanner} />;
}
```

The mounted shell notice also observes recovery so content and settings subscribers re-read
through their normal data loaders. Keep the notice mounted while the server is online.

Why injected rather than imported: [DR-005 portable package boundaries](../../../../../../docs/decisions/DR-005-portable-package-boundaries.md).
