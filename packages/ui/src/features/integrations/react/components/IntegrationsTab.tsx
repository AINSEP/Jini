import { useMemo, useState } from 'react';
import { agentHandleProps, agentSubHandle } from '@jini-ai/core/agent-handles';
import { useT } from '../../../i18n/index.js';
import { DEFAULT_MCP_CLIENT_ID, MCP_CLIENTS } from '../../constants.js';
import { createFakeMcpIntegrationsPort } from '../../dependencies.js';
import type { McpIntegrationsPort } from '../../ports.js';
import {
  isMcpInstallPrerequisiteMissing,
  methodLabelForClient,
  snippetForClient,
} from '../../rules.js';
import type { McpClientDescriptor, McpClientId, McpClientSnippet, McpInstallInfo } from '../../types.js';
import { useMcpInstallInfo } from '../hooks/useMcpInstallInfo.js';
import { ClientPicker } from './ClientPicker.js';
import { SnippetBlock } from './SnippetBlock.js';
import { CodexInstallToggleButton } from './CodexInstallToggleButton.js';

export interface IntegrationsTabProps {
  /** The MCP server name every generated snippet installs under — the
   *  parameter that replaces the origin's hardcoded product-name literal.
   *  Required: this is the one thing that makes the generated snippets
   *  actually correct for a given host. */
  serverName: string;
  clients?: readonly McpClientDescriptor[];
  /** Defaults to an in-memory fake — supply a real `McpIntegrationsPort`
   *  bound to your own daemon for production use. */
  port?: McpIntegrationsPort;
  /**
   * This tab's own agent handle. The client picker, the one-click install link, and the Codex
   * install/uninstall toggle all derive their own `data-agent-*` handle from this ONE base.
   */
  agentHandle?: string;
  /** Hooks the tab calls; defaults to the real ones, a test hands in fakes. */
  hooks?: IntegrationsTabHooks | undefined;
}

export const defaultIntegrationsTabHooks = { useT, useMcpInstallInfo };
export type IntegrationsTabHooks = typeof defaultIntegrationsTabHooks;

/**
 * Multi-client "install me as an MCP server" snippet generator. Origin:
 * `IntegrationsSection` in `SettingsDialog.tsx` — r6 §1.3: "Generic
 * mechanism, 100% branded content." Every snippet builder in `rules.ts` now
 * takes `serverName` as an explicit parameter instead of the origin's
 * hardcoded product-name literal, and the daemon transport
 * (`/api/mcp/install-info`, `/api/mcp/install/codex*`) is routed through the
 * injected `McpIntegrationsPort` instead of a hardcoded `fetch()` call.
 */
export function IntegrationsTab({
  serverName,
  clients = MCP_CLIENTS,
  port,
  agentHandle,
  hooks = defaultIntegrationsTabHooks,
}: IntegrationsTabProps) {
  const t = hooks.useT();
  const resolvedPort = useMemo(() => port ?? createFakeMcpIntegrationsPort(), [port]);
  const [clientId, setClientId] = useState<McpClientId>(DEFAULT_MCP_CLIENT_ID);
  const { info, error, loading } = hooks.useMcpInstallInfo(resolvedPort);
  const { client, resolved } = resolveClientSnippet({ clients, clientId, serverName, info });

  return (
    <section className="jini-settings-section jini-settings-integrations">
      <DaemonErrorCard error={error} />

      <CapabilitiesCard />

      <div className="jini-mcp-setup-card">
        <ClientPicker
          clients={clients}
          selectedClientId={clientId}
          onSelect={setClientId}
          methodLabels={info ? Object.fromEntries(clients.map((c) => [c.id, t(methodLabelForClient({ clientId: c.id }))])) : undefined}
          {...childHandleProps({ agentHandle, action: 'client' })}
        />

        {resolved ? <p className="jini-mcp-instruction">{t(resolved.instructionTemplate, resolved.instructionVars)}</p> : null}

        {client?.id === 'codex' ? <CodexInstallToggleButton port={resolvedPort} {...childHandleProps({ agentHandle, action: 'codex-toggle' })} /> : null}
        {resolved?.deeplink && info ? <DeeplinkInstallRow deeplink={resolved.deeplink} info={info} agentHandle={agentHandle} /> : null}

        <InstallSnippet resolved={resolved} loading={loading} error={error} />

        <PrerequisiteWarning info={info} />

        <div className="jini-mcp-restart-note">
          <strong>{t('Restart your client after installing.')}</strong>{' '}
          <span>{t('Most MCP clients only pick up new servers on restart.')}</span>
        </div>
      </div>
    </section>
  );
}

/**
 * The client the picker shows, and the snippet generated for THAT client (`null` until install
 * info loads, or when `clients` is empty).
 */
function resolveClientSnippet({
  clients,
  clientId,
  serverName,
  info,
}: {
  clients: readonly McpClientDescriptor[];
  clientId: McpClientId;
  serverName: string;
  info: McpInstallInfo | null;
}): { client: McpClientDescriptor | undefined; resolved: McpClientSnippet | null } {
  // The default selection can be absent from a restricted or later-replaced client list.
  // Generate for the same fallback the picker displays.
  const client = clients.find((c) => c.id === clientId) ?? clients[0];
  const resolved = info && client ? snippetForClient({ clientId: client.id, serverName, info }) : null;
  return { client, resolved };
}

/** `{ agentHandle }` for a child, derived from this tab's ONE base handle — or `{}` when the host published none. */
function childHandleProps({ agentHandle, action }: { agentHandle: string | undefined; action: string }): { agentHandle?: string } {
  return agentHandle ? { agentHandle: agentSubHandle({ base: agentHandle, action }) } : {};
}

/** Inline card for a failed install-info fetch; nothing while there is no error. */
function DaemonErrorCard({ error, useTHook = useT }: { error: string | null; useTHook?: typeof useT; }) {
  const t = useTHook();
  if (!error) return null;
  return <div className="jini-empty-card jini-empty-card-error">{t('Could not reach the daemon: {error}', { error })}</div>;
}

/** Standard server capabilities, translated by the host. */
function CapabilitiesCard({ useTHook = useT }: { useTHook?: typeof useT; }) {
  const t = useTHook();
  const resolvedCapabilities = [
    t('Read your project files'),
    t('Pull context into the conversation'),
    t('Use default, safe tool permissions'),
  ];
  return (
    <div className="jini-mcp-capabilities-card">
      <p className="jini-mcp-capabilities-label">{t('What this server can do')}</p>
      <ul className="jini-mcp-capabilities-list">
        {resolvedCapabilities.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

/** One-click deeplink install, inert (no `href`, `aria-disabled`) while a prerequisite is missing. */
function DeeplinkInstallRow({ deeplink, info, agentHandle, useTHook = useT }: { deeplink: string; info: McpInstallInfo; agentHandle: string | undefined; useTHook?: typeof useT; }) {
  const t = useTHook();
  const prerequisiteMissing = isMcpInstallPrerequisiteMissing(info);
  return (
    <div className="jini-mcp-deeplink-row">
      <a
        className={`jini-button jini-button-primary${prerequisiteMissing ? ' jini-button-disabled' : ''}`}
        // Origin disables this button via `disabled={!info.cliExists ||
        // !info.nodeExists}` — one-click install can't work until the
        // daemon/CLI prerequisite is actually built. An `<a>` has no
        // native `disabled`, so drop `href` (making it inert/
        // unfocusable-as-a-link) and mark `aria-disabled` instead of
        // silently letting the click through to a config that won't
        // work.
        href={prerequisiteMissing ? undefined : deeplink}
        aria-disabled={prerequisiteMissing || undefined}
        onClick={(event) => {
          if (prerequisiteMissing) event.preventDefault();
        }}
        rel="noopener noreferrer"
        {...agentHandleProps({}, { base: agentHandle, action: 'one-click-install', role: 'link', label: t('One-click install') })}
      >
        {t('One-click install')}
      </a>
      <span className="jini-hint">{t('Your editor will ask you to approve the install.')}</span>
    </div>
  );
}

/** The generated snippet, or a loading / could-not-resolve placeholder while there is none. */
function InstallSnippet({ resolved, loading, error, useTHook = useT }: { resolved: McpClientSnippet | null; loading: boolean; error: string | null; useTHook?: typeof useT; }) {
  const t = useTHook();
  const errorPlaceholder = error ? t('Could not resolve install paths.') : '';
  const placeholder = loading ? t('Loading install paths…') : errorPlaceholder;
  return (
    <SnippetBlock
      snippet={resolved?.snippet ?? ''}
      language={resolved?.language ?? 'json'}
      placeholder={placeholder}
    />
  );
}

/** Build/Node warning, shown only once install info has loaded and reports a missing prerequisite. */
function PrerequisiteWarning({ info, useTHook = useT }: { info: McpInstallInfo | null; useTHook?: typeof useT; }) {
  const t = useTHook();
  if (!info || !isMcpInstallPrerequisiteMissing(info)) return null;
  return (
    <div className="jini-empty-card jini-empty-card-warning">
      <strong>{!info.cliExists ? t('Build the server first.') : t('Node.js was not found.')}</strong>{' '}
      {info.buildHint ?? t('See your host application for build instructions.')}
    </div>
  );
}
