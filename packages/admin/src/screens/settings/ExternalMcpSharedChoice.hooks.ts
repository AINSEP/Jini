import { useState } from 'react';
import { describeApiError } from '@jini-ai/core/admin-runtime';

/**
 * @file The saved-connection chooser's controller. What it needs from the outside world is the
 * {@link ExternalMcpSharedChoicePort} on its own args, not a host request client: the host builds the
 * live port with its own integrations client and binds it into the hook it passes to
 * `ExternalMcpSharedChoice` as the required `useExternalMcpSharedChoiceHook` prop.
 *
 * A port rejection must be an `AdminApiError` (`@jini-ai/core/admin-runtime`) for its own message to
 * reach the operator; any other thrown value shows the action's fallback copy (core's
 * `describeApiError`), because a non-API exception is not approved copy.
 */

/** The owner-saved MCP connections the host reports for one server. */
export interface SharedView {
  available: boolean;
  connections: { credentialId: string; label: string }[];
  current: { credentialId: string; status: string; granted: boolean } | null;
}

/** The host's `/mcp-servers/:id/oauth/shared` operations, as this chooser calls them. Every method
 *  rejects with an `AdminApiError` on an API failure. */
export interface ExternalMcpSharedChoicePort {
  listSharedMcpConnections(required: { serverId: string }, optional?: Record<string, never>): Promise<SharedView>;
  useSharedMcpConnection(required: { serverId: string; credentialId: string }): Promise<unknown>;
  stopSharedMcpConnection(required: { serverId: string }, optional?: Record<string, never>): Promise<unknown>;
  useLocalMcpConnection(required: { serverId: string }, optional?: Record<string, never>): Promise<unknown>;
}

export interface ExternalMcpSharedChoiceController {
  view: SharedView | undefined; error: string; pending: boolean;
  load: () => Promise<void>;
  chooseSaved: (required: { credentialId: string }, optional?: Record<string, never>) => Promise<void>;
  stopHere: () => Promise<void>;
  chooseLocal: () => Promise<void>;
}

/** The hook shape `ExternalMcpSharedChoice` calls — the host binds its port into it. */
export type UseExternalMcpSharedChoice = (required: { serverId: string; onChanged: () => void }) => ExternalMcpSharedChoiceController;

/** Load and select owner-saved MCP connections for this server. */
export function useExternalMcpSharedChoice({ serverId, onChanged, port }: { serverId: string; onChanged: () => void; port: ExternalMcpSharedChoicePort }, _options = {}): ExternalMcpSharedChoiceController {
  const [view, setView] = useState<SharedView>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  async function load() {
    setPending(true); setError('');
    try { setView(await port.listSharedMcpConnections({ serverId })); }
    catch (cause) { setError(describeApiError({ e: cause, fallback: 'Saved connections could not be opened. Try opening them again.' })); }
    finally { setPending(false); }
  }
  async function execute({ run, fallback }: { run: () => Promise<unknown>; fallback: string }) {
    setPending(true); setError('');
    // load catches its own error; the host callback still runs after that refresh attempt.
    try { await run(); await load(); onChanged(); }
    catch (cause) { setError(describeApiError({ e: cause, fallback })); }
    finally { setPending(false); }
  }
  async function chooseSaved({ credentialId }: { credentialId: string }, _options = {}) {
    if (!credentialId) return;
    return execute({ run: () => port.useSharedMcpConnection({ serverId, credentialId }),
      fallback: 'This saved connection could not be granted to this server. Choose another connection or sign in.' });
  }
  const stopHere = () => execute({ run: () => port.stopSharedMcpConnection({ serverId }),
    fallback: 'The connection could not be stopped here. Try again.' });
  const chooseLocal = () => execute({ run: () => port.useLocalMcpConnection({ serverId }),
    fallback: 'The local connection could not be selected. Try again.' });
  return { view, error, pending, load, chooseSaved, stopHere, chooseLocal };
}
