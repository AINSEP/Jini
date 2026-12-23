import { LocalCliAgentCard } from './LocalCliAgentCard.js';

import type { ReactNode } from 'react';
import { agentHandleProps, buildAgentListHandles } from '@jini-ai/core/agent-handles';
import { useT } from '../../../i18n/index.js';
import type {
  AgentCliEnvFieldSpec,
  AgentScanState,
  AgentTestState,
  ExecutionCardAgent,
  LocalCliConfig,
} from '@jini-ai/core/contracts/execution';
import { useLocalCliAgentList, type UseLocalCliAgentListResult } from '../hooks/useLocalCliAgentList.js';

export interface LocalCliAgentListProps {
  agents: readonly ExecutionCardAgent[];
  config: LocalCliConfig;
  scan: AgentScanState;
  onSelect: (agentId: string) => void;
  onModelChange: (agentId: string, model: string) => void;
  onReasoningChange: (agentId: string, reasoning: string) => void;
  onEnvChange: (agentId: string, envKey: string, value: string) => void;
  cliEnvFields: readonly AgentCliEnvFieldSpec[];
  onRescan?: (() => void) | undefined;
  onTest?: ((agent: ExecutionCardAgent) => void) | undefined;
  agentTest: AgentTestState;
  renderAgentIcon?: ((agent: ExecutionCardAgent) => ReactNode) | undefined;
  /**
   * Where detection ran, in the host's own words — "on this machine" for a
   * desktop app, "on the server" for a deployed one.
   *
   * This is host-supplied because this package cannot know: the same component
   * backs a local app whose CLIs really are the operator's, and a hosted CMS
   * whose detection runs on the server. Hardcoding "on this machine" made the
   * hosted case state something false. The default below says only what is
   * true in both shapes.
   */
  scopeLabel?: string | undefined;
  /** This list's own agent handle — see `ExecutionTab`'s `agentHandle` doc. Each card gets its own
   *  distinct sub-handle, derived from the agent's own stable id via `buildAgentListHandles`. */
  agentHandle?: string;
  /** Injection seam for the not-installed disclosure state. */
  useAgentList?: typeof useLocalCliAgentList | undefined;
  useTHook?: typeof useT;
  useLocalCliAgentCardsHook?: typeof useLocalCliAgentCards;
}

/**
 * The detected code-agent CLIs, as a selectable card grid.
 *
 * Origin: the `daemon`-mode branch of `SettingsDialog.tsx`'s execution tab —
 * its agent group header, rescan control, and card grid. The origin's
 * managed-runtime entry (wallet, sign-in, plan upgrades) is left behind; see
 * `LocalCliAgentCard` for what that split does and does not cover.
 */
export function LocalCliAgentList({
  agents,
  config,
  scan,
  onSelect,
  onModelChange,
  onReasoningChange,
  onEnvChange,
  cliEnvFields,
  onRescan,
  onTest,
  agentTest,
  renderAgentIcon,
  scopeLabel,
  agentHandle,
  useAgentList = useLocalCliAgentList,
  useTHook = useT,
  useLocalCliAgentCardsHook = useLocalCliAgentCards,
}: LocalCliAgentListProps) {
  const t = useTHook();
  const { installedCount, renderCard } = useLocalCliAgentCardsHook({ agents, config, onSelect, onModelChange, onReasoningChange, onEnvChange, cliEnvFields, onRescan, onTest, agentTest, renderAgentIcon, agentHandle });
  const scope = scopeLabel ?? t('Runs a code-agent CLI detected by the host.');
  const list = useAgentList({ agents, selectedAgentId: config.agentId });
  const refreshing = isRefreshing({ agents, scan });
  const noneDetected = isEmptyCliScan(installedCount, scan, refreshing);

  return (
    <section className="jini-settings-section jini-local-cli">
      <div className="jini-section-head">
        <LocalCliHeading noneDetected={noneDetected} installedCount={installedCount} t={t} />
        {refreshing ? <span className="jini-agent-scan-ring" role="status" aria-label={t('Scanning…')} /> : null}
        {onRescan ? (
          <button
            type="button"
            className="jini-btn jini-local-cli-rescan"
            disabled={scan.status === 'scanning'}
            onClick={onRescan}
            {...agentHandleProps({}, { base: agentHandle, action: 'rescan', role: 'button', label: t('Rescan') })}
          >
            {scan.status === 'scanning' ? t('Scanning…') : t('↻ Rescan')}
          </button>
        ) : null}
      </div>

      <p className="jini-field-hint jini-local-cli-scope">{scope}</p>

      {/* A failed scan is reported as a failure and never as an empty result:
          "detection could not run" and "detection found nothing" are different
          answers, and only one of them justifies telling the operator they
          have no CLIs installed. */}
      {scan.status === 'error' ? (
        <p className="jini-field-hint is-error" role="alert">
          {scan.message}
        </p>
      ) : null}

      <LocalCliAgentGrid agents={agents} scan={scan} list={list} showInstallable={noneDetected} renderCard={renderCard} agentHandle={agentHandle} />
    </section>
  );
}

function isEmptyCliScan(installedCount: number, scan: AgentScanState, refreshing: boolean): boolean {
  return installedCount === 0 && !refreshing && scan.status !== 'error' && scan.status !== 'scanning';
}

function LocalCliHeading({ noneDetected, installedCount, t }: {
  noneDetected: boolean; installedCount: number; t: ReturnType<typeof useT>;
}) {
  return <div className="jini-section-head-text">
    <h4 className="jini-agent-group-head">
      {noneDetected ? t('No agent CLIs detected.') : t('Your CLIs')}{installedCount > 0 ? ` (${installedCount})` : ''}
    </h4>
    {installedCount > 0 && <p className="jini-field-hint">{t('Pick the CLI that runs your prompts.')}</p>}
  </div>;
}

/** A pending catalog stays busy between polls, until it settles or the read fails. */
function isRefreshing({ agents, scan }: Pick<LocalCliAgentListProps, 'agents' | 'scan'>, _options = {}) {
  return agents.length > 0 && (scan.status === 'scanning'
    || (scan.status === 'ok' && agents.some(agent => agent.discoveryPending)));
}

/** Scan-state precedence and the not-installed disclosure belong to one grid. */
function LocalCliAgentGrid({ agents, scan, list, showInstallable, renderCard, agentHandle, useTHook = useT }: {
  agents: readonly ExecutionCardAgent[];
  scan: AgentScanState;
  list: UseLocalCliAgentListResult;
  showInstallable: boolean;
  renderCard: (agent: ExecutionCardAgent) => ReactNode;
  agentHandle?: string | undefined;
  useTHook?: typeof useT;
}) {
  const t = useTHook();
  if (scan.status === 'scanning' && agents.length === 0) {
    return (
      <div className="jini-agent-scan-card" role="status" aria-live="polite">
        <span className="jini-agent-scan-ring" aria-hidden="true" />
        <strong>{t('Scanning for installed agents…')}</strong>
      </div>
    );
  }
  if (agents.length === 0) return null;
  if (showInstallable) {
    return <div className="jini-agent-grid">{[...list.visible, ...list.collapsed].map(renderCard)}</div>;
  }
  return (
    <>
      <div className="jini-agent-grid">{list.visible.map(renderCard)}</div>
      {list.collapsed.length > 0 ? (
        <>
          <button
            type="button"
            className="jini-btn jini-local-cli-more"
            aria-expanded={list.showCollapsed}
            onClick={() => list.toggleCollapsed()}
            {...agentHandleProps({}, { base: agentHandle, action: 'toggle-not-installed', role: 'button', label: t('Show not-installed CLIs') })}
          >
            {list.showCollapsed
              ? t('Hide not installed')
              : t('Show {count} not installed').replace('{count}', String(list.collapsed.length))}
          </button>
          {list.showCollapsed ? <div className="jini-agent-grid">{list.collapsed.map(renderCard)}</div> : null}
        </>
      ) : null}
    </>
  );
}

type CardInput = { [K in 'agents' | 'config' | 'onSelect' | 'onModelChange' | 'onReasoningChange' | 'onEnvChange' | 'cliEnvFields' | 'onRescan' | 'onTest' | 'agentTest' | 'renderAgentIcon' | 'agentHandle']: LocalCliAgentListProps[K] };

/** Render each agent with its own stable handle and the host's shared actions. */
function useLocalCliAgentCards({ agents, config, onSelect, onModelChange, onReasoningChange, onEnvChange, cliEnvFields, onRescan, onTest, agentTest, renderAgentIcon, agentHandle }: CardInput, _options = {}) {
  const installedCount = agents.filter((agent) => agent.installed).length;
  const handleList = agentHandle ? buildAgentListHandles({ prefix: agentHandle, ids: agents.map((agent) => agent.id) }) : undefined;
  const cardHandles = new Map(agents.map((agent, index) => [agent.id, handleList?.[index]]));
  const renderCard = (agent: ExecutionCardAgent) => {
    const handle = cardHandles.get(agent.id);
    return (
      <LocalCliAgentCard
        key={agent.id}
        agent={agent}
        config={config}
        selected={config.agentId === agent.id}
        onSelect={onSelect}
        onModelChange={onModelChange}
        onReasoningChange={onReasoningChange}
        onEnvChange={onEnvChange}
        cliEnvFields={cliEnvFields}
        renderIcon={renderAgentIcon}
        onTest={onTest}
        agentTest={agentTest}
        onRescan={onRescan}
        {...(handle ? { agentHandle: handle } : {})}
      />
    );
  };

  return { installedCount, renderCard };
}
