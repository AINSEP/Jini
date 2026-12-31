import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { agentHandleProps, agentSubHandle } from '@jini-ai/core/agent-handles';
import { useT } from '../../../i18n/index.js';
import { DEFAULT_AGENT_CLI_ENV_FIELDS } from '../../constants.js';
import type { AgentCliEnvFieldSpec, ExecutionCardAgent, ExecutionConfig, ExecutionMode, ExecutionPort, ProviderPreset } from '@jini-ai/core/contracts/execution';
import {
  isValidApiBaseUrl,
  nextConfigForAgentCliEnvChange,
  nextConfigForAgentModel,
  nextConfigForAgentReasoning,
  nextConfigForAgentSelect,
  presetRequiresApiKey,
  resolveSelectedPreset,
  selectedAgentModel,
} from '../../rules.js';
import type { useExecutionTab } from '../hooks/useExecutionTab.js';
import type { ExecutionCredentialController, ExecutionCredentialView } from '../hooks/use-execution-credential.hooks.js';
import { useByokPane, useExecutionTabView } from './ExecutionTab.hooks.js';
import { ByokProviderForm } from './ByokProviderForm.js';
import { LocalCliAgentList } from './LocalCliAgentList.js';
import { ProviderChipGroup } from './ProviderChipGroup.js';

/** A host's own extra segment on the mode switch, already translated. */
export interface ExecutionTabExtra {
  title: string;
  /** The caption beside the title, in the same place the two built-in segments show theirs. */
  meta: string;
  /** Shown in place of the Local CLI or API key pane while the segment is selected. */
  content: ReactNode;
}

/** A segment of the mode switch: one of the two modes, or the host's extra tab. */
type ExecutionSegmentId = ExecutionMode | 'extra';

export interface ExecutionTabProps {
  config: ExecutionConfig;
  onConfigChange: (config: ExecutionConfig) => void;
  port: ExecutionPort;
  /** Host-owned endpoint catalog. Omitted means manual endpoint entry. */
  presets?: readonly ProviderPreset[];
  /** Per-agent CLI env-var catalog (proxy URLs, custom config dirs, a
   *  binary-path override). Defaults to this package's starter set for the
   *  CLIs it already knows about — a host with a different/larger agent
   *  roster passes its own, same convention as `presets`. */
  cliEnvFields?: readonly AgentCliEnvFieldSpec[];
  /** Disables Local CLI with an explanatory title, for hosts that cannot run
   *  local subprocesses (e.g. a hosted deployment). */
  localCliUnavailableReason?: string;
  /** Rendered in each agent card's icon slot — vendor marks are the host's to
   *  supply, since this package ships no logo set. */
  renderAgentIcon?: (agent: ExecutionCardAgent) => ReactNode;
  /** Where local-CLI detection actually runs, in the host's words. See
   *  `LocalCliAgentListProps.scopeLabel` — a hosted deployment must not tell
   *  the operator these are the CLIs "on this machine". */
  localCliScopeLabel?: string;
  ariaLabel?: string;
  /** Shows the API key side, key form included, even while the saved mode is Local CLI, for a host that
   *  sends someone here to enter a key. Nothing is saved by arriving: the first click on the mode switch
   *  (either side) saves that mode as usual and ends this view. Read when it turns `true`, so a host may
   *  drop it again at once. */
  apiKeyFirst?: boolean;
  /** Called when the person clicks a side of the mode switch, after the click has been handled. Only that click: a
   *  provider, model or URL change on the API key side also arrives in `onConfigChange` with the saved mode, so a host
   *  cannot tell the two apart from the config. */
  onModeSwitchClick?: () => void;
  /** A third segment on the mode switch for a host's own content, such as settings that belong beside the
   *  assistant's runtime but are not part of either mode. A view only: selecting it saves nothing, does not
   *  call `onConfigChange` or `onModeSwitchClick`, and leaves the saved mode as it is. A click on Local CLI or
   *  API key afterwards works as usual. It stays reachable while Local CLI is unavailable. Omitted, the switch
   *  has the two segments it always had. */
  extraTab?: ExecutionTabExtra;
  /** The host's own name for the bring-your-own-key tab, already translated. Defaults to "API key";
   *  the key field's label inside the tab is unaffected. */
  byokTabLabel?: string;
  /**
   * Pass-throughs to the internal `ByokProviderForm`'s identically-named props — see that
   * component's own doc comments for the full contract (write-only credential display, the
   * placeholder-never-a-value safety property, and the footer slot).
   *
   * Added here rather than only on `ByokProviderForm` because a host whose BYOK config is
   * ALSO offering Local CLI (the common case — see `types.ts`'s `ExecutionMode`) has no way to
   * reach `ByokProviderForm` directly: it is `ExecutionTab` that owns the mode switch and
   * renders the BYOK section conditionally. Without these, a host storing its admin's own key
   * server-side (as opposed to the visitor-key screen, which renders `ByokProviderForm` on its
   * own because it has no Local CLI option to switch away from) would have to fork this
   * component to add write-only display — exactly the mistake one host integration already made
   * and reverted. Omitted by every existing caller, so the rendered output is byte-identical
   * without them.
   */
  apiKeyFooter?: ReactNode;
  formFooter?: ReactNode;
  apiKeyStoredExternally?: boolean;
  apiKeyPlaceholder?: string;
  /**
   * Whether the tab may run model discovery right now. Defaults to `true`.
   *
   * For a host that holds a key the browser cannot read and knows that key cannot be used at the
   * selected endpoint, e.g. a key its backend saved for another provider and refuses to send anywhere
   * else. With nothing typed, discovery then has nothing it may send, so the tab stays idle instead of
   * showing that refusal.
   *
   * Read when discovery would run anyway (an endpoint change, a key typed or cleared, Test connection)
   * and deliberately NOT a trigger of its own. A host flips it to `true` when its stored key is
   * re-pointed at the selected endpoint, and probing on that flip alone would send the key there
   * without the operator asking. Turning it `false` only resets discovery to idle and discards any
   * response still in flight, which sends nothing. Forward `credentialRead` to resume a probe held
   * for the initial credential lookup.
   */
  canDiscoverModels?: boolean;
  /** Optional view from the admin credential hook. Its initial read can release a held discovery. */
  credentialRead?: ExecutionCredentialController<ExecutionCredentialView>['credentialRead'];
  /** Pass-through to `useExecutionTab`'s `describeProbeError` — see that option's doc. Words a failed
   *  model discovery and a failed Test connection. */
  describeProbeError?: (error: unknown) => string;
  /**
   * This tab's own agent handle, published by the host. Every interactive control below — the mode
   * switch, every provider chip, the whole BYOK card, and every detected-CLI card — derives its own
   * `data-agent-*` handle from this ONE base via `agentHandleProps`/`agentSubHandle`. Omit and no
   * `data-agent-*` markup is emitted anywhere in this tab — additive, never a behavior change.
   */
  agentHandle?: string;
  useTHook?: typeof useT;
  useExecutionTabViewHook?: typeof useExecutionTabView;
}

function modelDiscoveryAllowed({ config, presets, hostCanDiscoverModels, credentialRead }: {
  config: ExecutionConfig; presets: readonly ProviderPreset[]; hostCanDiscoverModels: boolean;
  credentialRead: ExecutionTabProps['credentialRead'];
}): boolean {
  // A host that forwards no read state keeps its own flag as the whole rule.
  if (!credentialRead) return hostCanDiscoverModels;
  if (credentialRead.status === 'pending') return false;
  // An explicitly keyless provider can discover after an empty credential read.
  if (credentialRead.missingKey && presetRequiresApiKey({ preset: resolveSelectedPreset({ presets, config: config.byok }) })) return false;
  return hostCanDiscoverModels;
}

/**
 * "Execution mode" — the Local CLI ↔ bring-your-own-key switch, its provider
 * and gateway chip rows, and the BYOK credential form.
 *
 * Controlled: the host owns `config` and persists it however it likes (in the
 * canary host that is a settings ledger). The tab owns only the async edges,
 * via `ExecutionPort`.
 *
 * Origin: `SettingsDialog.tsx` lines 4080-5336. The origin's managed-runtime
 * wallet — balance polling, top-up, sign-in coachmarks — is deliberately not
 * ported; it is product-bound, not generic.
 */
export function ExecutionTab({
  config,
  onConfigChange,
  port,
  presets = [],
  cliEnvFields = DEFAULT_AGENT_CLI_ENV_FIELDS,
  localCliUnavailableReason,
  renderAgentIcon,
  localCliScopeLabel,
  ariaLabel,
  apiKeyFirst = false,
  onModeSwitchClick,
  extraTab,
  byokTabLabel,
  apiKeyFooter,
  formFooter,
  apiKeyStoredExternally,
  apiKeyPlaceholder,
  canDiscoverModels: hostCanDiscoverModels = true,
  credentialRead,
  describeProbeError,
  agentHandle,
  useTHook = useT,
  useExecutionTabViewHook = useExecutionTabView,
}: ExecutionTabProps) {
  const t = useTHook();
  const canDiscoverModels = modelDiscoveryAllowed({ config, presets, hostCanDiscoverModels, credentialRead });
  const { tab, selectedPreset, setMode, commitBaseUrl, isBaseUrlApproved } = useExecutionTabViewHook({ config, onConfigChange, port, presets, canDiscoverModels, describeProbeError, credentialReadSettled: credentialRead?.status === 'settled' });

  const modes = executionModes({ t }, { byokTabLabel, extraTab });
  const [viewingApiKey, setViewingApiKey] = useState(apiKeyFirst);
  const [viewingExtra, setViewingExtra] = useState(false);
  useEffect(() => { if (apiKeyFirst) { setViewingApiKey(true); setViewingExtra(false); } }, [apiKeyFirst]);
  // View only: `config.mode` stays what is saved until the person clicks a side of the switch.
  const shownMode = viewingApiKey ? 'byok' : config.mode;
  const shownExtra = viewingExtra && extraTab ? extraTab : null;

  return (
    <div className="jini-settings-execution" aria-label={ariaLabel ?? t('Execution mode')}>
      <ExecutionModeSwitch
        modes={modes}
        activeMode={shownExtra ? 'extra' : shownMode}
        localCliUnavailableReason={localCliUnavailableReason}
        onSelect={(segment) => {
          // The extra tab is a view: it neither saves a mode nor tells the host about a mode click.
          if (segment === 'extra') { setViewingExtra(true); return; }
          setViewingExtra(false);
          setViewingApiKey(false);
          setMode(segment);
          onModeSwitchClick?.();
        }}
        agentHandle={agentHandle}
      />

      {shownExtra ? (
        <section className="jini-settings-section jini-settings-extra">{shownExtra.content}</section>
      ) : shownMode === 'local-cli' ? (
        <LocalCliPane
          config={config}
          onConfigChange={onConfigChange}
          tab={tab}
          cliEnvFields={cliEnvFields}
          renderAgentIcon={renderAgentIcon}
          localCliScopeLabel={localCliScopeLabel}
          agentHandle={agentHandle}
        />
      ) : (
        <ByokPane
          config={config}
          onConfigChange={onConfigChange}
          presets={presets}
          selectedPreset={selectedPreset}
          tab={tab}
          canDiscoverModels={canDiscoverModels}
          canListModels={typeof port.listModels === 'function'}
          approval={{ commitBaseUrl, isBaseUrlApproved }}
          formProps={{ apiKeyFooter, formFooter, apiKeyStoredExternally, apiKeyPlaceholder }}
          agentHandle={agentHandle}
        />
      )}
    </div>
  );
}

/** The segments' wording: the host's where it gave some, this package's otherwise. The captions of the two modes
 *  are always this package's and short: where local-CLI detection ran can be a long sentence, and the agent list
 *  below is the one place that says it. The host's extra tab, when it gave one, comes last with its own words. */
function executionModes({ t }: { t: ReturnType<typeof useT> }, { byokTabLabel, extraTab }: {
  byokTabLabel?: string | undefined;
  extraTab?: ExecutionTabExtra | undefined;
} = {}): ReadonlyArray<{ id: ExecutionSegmentId; title: string; meta: string }> {
  return [
    { id: 'local-cli', title: t('Local CLI'), meta: t('Use a code-agent CLI') },
    { id: 'byok', title: byokTabLabel ?? t('API key'), meta: t('Use your own API credentials') },
    ...(extraTab ? [{ id: 'extra' as const, title: extraTab.title, meta: extraTab.meta }] : []),
  ];
}

/** The Local CLI ↔ API key segmented control, plus the host's extra tab when it gave one. Local CLI is
 *  disabled, with the host's reason as its tooltip and caption, while the host says it is unavailable. */
function ExecutionModeSwitch({ modes, activeMode, localCliUnavailableReason, onSelect, agentHandle, useTHook = useT }: {
  modes: ReadonlyArray<{ id: ExecutionSegmentId; title: string; meta: string }>;
  activeMode: ExecutionSegmentId;
  localCliUnavailableReason: string | undefined;
  onSelect: (segment: ExecutionSegmentId) => void;
  agentHandle: string | undefined;
  useTHook?: typeof useT;
}) {
  const t = useTHook();
  const localCliDisabled = Boolean(localCliUnavailableReason);
  return (
    <div
      className="jini-seg-control"
      role="tablist"
      aria-label={t('Execution mode')}
      style={{ '--seg-cols': modes.length } as CSSProperties}
    >
      {modes.map((mode) => {
        const disabled = mode.id === 'local-cli' && localCliDisabled;
        return (
          <button
            key={mode.id}
            type="button"
            role="tab"
            aria-selected={activeMode === mode.id}
            disabled={disabled}
            title={disabled ? localCliUnavailableReason : undefined}
            className={'jini-seg-btn' + (activeMode === mode.id ? ' active' : '')}
            onClick={() => onSelect(mode.id)}
            {...agentHandleProps({}, { base: agentHandle, ...({ action: `mode-${mode.id}`, role: 'button', label: mode.title }) })}
          >
            <span className="jini-seg-title">{mode.title}</span>
            <span className="jini-seg-meta">
              {disabled ? localCliUnavailableReason : mode.meta}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** The BYOK half of the tab: protocol and gateway chip rows over the credential card. */
function ByokPane({
  config, onConfigChange, presets, selectedPreset, tab, canDiscoverModels, canListModels, approval, formProps, agentHandle,
  useTHook = useT,
  useByokPaneHook = useByokPane,
}: {
  config: ExecutionConfig;
  onConfigChange: (config: ExecutionConfig) => void;
  presets: readonly ProviderPreset[];
  selectedPreset: ProviderPreset | null;
  tab: ReturnType<typeof useExecutionTab>;
  canDiscoverModels: boolean;
  canListModels: boolean;
  approval: EndpointApproval;
  formProps: {
    apiKeyFooter: ReactNode;
    formFooter: ReactNode;
    apiKeyStoredExternally: boolean | undefined;
    apiKeyPlaceholder: string | undefined;
  };
  agentHandle: string | undefined;
  useTHook?: typeof useT;
  useByokPaneHook?: typeof useByokPane;
}) {
  const t = useTHook();
  const { protocols, gateways, configuredPresetIds, selectPreset, selectedPresetId } = useByokPaneHook({
    config, onConfigChange, presets, selectedPreset, ...approval, canDiscoverModels: canDiscoverModels && canListModels,
  });
  const chipProps = { selectedPresetId, configuredPresetIds, onSelect: selectPreset, configuredLabel: t('Configured'), unsetLabel: t('Not configured') };
  return (
    <section className="jini-settings-section jini-settings-byok">
      <ProviderChipGroup
        {...chipProps}
        label={t('Protocols')}
        presets={protocols}
        {...subHandleProps(agentHandle, 'protocol')}
      />
      <ProviderChipGroup
        {...chipProps}
        label={t('Gateways')}
        presets={gateways}
        {...subHandleProps(agentHandle, 'gateway')}
      />
      <ByokProviderForm
        config={config.byok}
        onConfigChange={(byok) => onConfigChange({ ...config, byok })}
        preset={selectedPreset}
        {...subHandleProps(agentHandle, 'byok')}
        // The WHOLE catalog, not the `protocols`/`gateways` halves the chip rows take: the card
        // only reads it to recognise a pasted key as some other row's, and a key pasted from a
        // gateway into a protocol field is exactly the mistake worth naming.
        presets={presets}
        modelDiscovery={tab.modelDiscovery}
        connectionTest={tab.connectionTest}
        // Also re-runs discovery with the CURRENT byok config, not just the
        // connectivity probe — see this file's model-discovery effect above
        // for why that matters: a stale "could not load live models" error
        // from before this key existed (or from any earlier transient
        // failure) would otherwise never clear, even once Test Connection
        // itself goes green with the same config.
        onTestConnection={() => testEndpoint({ byok: config.byok, tab, approval, canDiscover: canDiscoverModels && canListModels })}
        // Typing only patches the displayed config; blur or Enter is the operator committing the
        // endpoint for the CURRENT provider/protocol pair.
        onBaseUrlCommit={({ baseUrl }) => approval.commitBaseUrl({ endpoint: { providerId: config.byok.providerId, protocol: config.byok.protocol, baseUrl } })}
        {...(formProps.apiKeyFooter !== undefined ? { apiKeyFooter: formProps.apiKeyFooter } : {})}
        {...(formProps.formFooter !== undefined ? { formFooter: formProps.formFooter } : {})}
        {...(formProps.apiKeyStoredExternally !== undefined ? { apiKeyStoredExternally: formProps.apiKeyStoredExternally } : {})}
        {...(formProps.apiKeyPlaceholder !== undefined ? { apiKeyPlaceholder: formProps.apiKeyPlaceholder } : {})}
      />
    </section>
  );
}

type EndpointApproval = Pick<ReturnType<typeof useExecutionTabView>, 'commitBaseUrl' | 'isBaseUrlApproved'>;

/**
 * Test connection is an explicit commit of the endpoint it tests. An incomplete or disallowed URL
 * goes to neither probe (the key would travel with it). Approval is read BEFORE committing: a newly
 * approved endpoint is discovered by the tab's automatic discovery effect, so calling `loadModels`
 * here too would probe it twice; an already approved one gets this explicit discovery retry, which
 * is what clears a stale "could not load live models" error once the connection itself goes green.
 */
function testEndpoint({ byok, tab, approval, canDiscover }: {
  byok: ExecutionConfig['byok']; tab: ReturnType<typeof useExecutionTab>; approval: EndpointApproval; canDiscover: boolean;
}, _optional = {}): void {
  const trimmed = byok.baseUrl.trim();
  if (trimmed && !isValidApiBaseUrl({ raw: trimmed })) return;
  const endpoint = { providerId: byok.providerId, protocol: byok.protocol, baseUrl: trimmed };
  const wasApproved = approval.isBaseUrlApproved({ endpoint });
  approval.commitBaseUrl({ endpoint });
  tab.testConnection({ ...byok, baseUrl: trimmed });
  if (wasApproved && canDiscover) tab.loadModels({ ...byok, baseUrl: trimmed });
}

/** The Local CLI half of the tab: detected agents, wired to the config's next-state rules. */
function LocalCliPane({ config, onConfigChange, tab, cliEnvFields, renderAgentIcon, localCliScopeLabel, agentHandle }: {
  config: ExecutionConfig;
  onConfigChange: (config: ExecutionConfig) => void;
  tab: ReturnType<typeof useExecutionTab>;
  cliEnvFields: readonly AgentCliEnvFieldSpec[];
  renderAgentIcon: ExecutionTabProps['renderAgentIcon'];
  localCliScopeLabel: ExecutionTabProps['localCliScopeLabel'];
  agentHandle: string | undefined;
}) {
  return (
    <LocalCliAgentList
      agents={tab.agents}
      config={config.localCli}
      scan={tab.scan}
      agentTest={tab.agentTest}
      onSelect={(agentId) => onConfigChange(nextConfigForAgentSelect({ config, agentId }))}
      onModelChange={(agentId, model) =>
        onConfigChange(nextConfigForAgentModel({ config, agentId, model }))
      }
      onReasoningChange={(agentId, reasoning) =>
        onConfigChange(nextConfigForAgentReasoning({ config, agentId, reasoning }))
      }
      onEnvChange={(agentId, envKey, value) =>
        onConfigChange(nextConfigForAgentCliEnvChange({ config, agentId, envKey, rawValue: value }))
      }
      cliEnvFields={cliEnvFields}
      onRescan={tab.canRescan ? tab.rescan : undefined}
      onTest={
        tab.canTestAgent
          ? (agent) => tab.testAgent(agent.id, selectedAgentModel({ config: config.localCli, agent }) || undefined)
          : undefined
      }
      renderAgentIcon={renderAgentIcon}
      scopeLabel={localCliScopeLabel}
      {...subHandleProps(agentHandle, 'local-cli')}
    />
  );
}

/** `{ agentHandle }` for a child's sub-handle under this tab's base, or nothing when no base is set. */
function subHandleProps(agentHandle: string | undefined, action: string): { agentHandle?: string } {
  return agentHandle ? { agentHandle: agentSubHandle({ base: agentHandle, action }) } : {};
}
