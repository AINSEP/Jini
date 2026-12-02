import { useSyncExternalStore } from "react";

import type { ServerConnectionStatus, ServerReconnect } from "../../../../browser/server-reconnect.js";

/** The injected slice of the host's reconnect store that the banner reads. */
export type ServerConnectionStatusPort = Pick<ServerReconnect, "subscribe" | "getStatus">;

/** What the banner shows for each status; `null` = nothing (the server is answering). Host copy: it may
 *  name the product and its server. */
export type ServerConnectionBannerText = Readonly<Record<ServerConnectionStatus, string | null>>;

/**
 * The live server-connection status from the host's reconnect store and the banner line for it.
 * @param required.reconnect - The host's reconnect store; no default, the host owns the one instance.
 * @param required.text - The host's banner copy per status.
 */
export function useServerConnectionBanner(
  required: { reconnect: ServerConnectionStatusPort; text: ServerConnectionBannerText },
  _optional: Record<string, never> = {},
): { status: ServerConnectionStatus; text: string | null } {
  const { reconnect } = required;
  const status = useSyncExternalStore(reconnect.subscribe, reconnect.getStatus, reconnect.getStatus);
  return { status, text: required.text[status] };
}

export type { ServerConnectionStatus } from "../../../../browser/server-reconnect.js";
