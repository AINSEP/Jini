import { createDaemonChatPaneProps } from '@jini-ai/chat/react';

/**
 * The daemon-backed props for every pane in this host. `''` as the base URL because
 * `vite.config.ts` proxies `/api` to the daemon, so the page is already same-origin with it.
 *
 * One shared instance rather than one per pane, so a user who moves between the main app and a lab
 * page is held to one per-turn upload quota.
 *
 * No pane adds composer slots, and only the desktop shell has a folder picker (`App.tsx` passes it
 * from the preload bridge), so both are declared as left out.
 */
export const PLAYGROUND_DAEMON_CHAT_PANE_PROPS = createDaemonChatPaneProps(
  { baseUrl: '', fetch: (input, init) => globalThis.fetch(input, init) },
  { omit: ['composerSlots', 'workingDirectoryAccess'] },
);
