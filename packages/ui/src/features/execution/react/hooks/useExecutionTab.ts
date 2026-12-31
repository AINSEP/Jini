import { useCallback, useEffect, useRef, useState } from 'react';
import { withoutKey } from '@jini-ai/core/redaction';
import type { AgentScanState, AgentTestState, ByokConfig, ConnectionTestState, ExecutionCardAgent, ExecutionPort, LocalCliConfig, ModelDiscoveryState } from '@jini-ai/core/contracts/execution';
import { agentTestMatches, sortDetectedAgents } from '../../rules.js';
import { useSettlementGeneration } from '../../../panel-kit/hooks/use-settlement-generation.hooks.js';

type ModelDiscoveryListener = (result: { request: ByokConfig; models: readonly string[] }) => void;

export interface UseExecutionTabOptions {
  port: ExecutionPort;
  /** Controlled selection. Changing CLI or effective model retires its previous test. */
  localCli?: LocalCliConfig;
  /** Skips the mount-time detection call — useful when the host already has
   *  agents in hand, or when the tab is rendered but not visible. */
  autoDetect?: boolean;
  /**
   * Turns a rejected BYOK probe (`testConnection` or `listModels`) into the message the tab shows.
   * Defaults to the error's own message.
   *
   * For a host whose backend refuses some probes in words written for API callers. The host knows its
   * own error codes and the operator's locale; this package knows neither.
   *
   * Read through a ref when the probe settles, so it never becomes part of `testConnection`'s or
   * `loadModels`'s identity. Hosts pass inline arrows, and `ExecutionTab`'s discovery effect depends on
   * `loadModels`: an identity that followed this function would re-probe on every render.
   */
  describeProbeError?: (error: unknown) => string;
  /** Called only for the current successful discovery, with the config that was probed. */
  onModelsDiscovered?: ModelDiscoveryListener;
}

export interface UseExecutionTabResult {
  agents: readonly ExecutionCardAgent[];
  scan: AgentScanState;
  connectionTest: ConnectionTestState;
  /** Result of the most recent `loadModels` call. `{status:'idle'}` until one
   *  runs. A `'error'` state is a real, renderable failure — distinct from
   *  `'ok'` with an empty list — see `ModelDiscoveryState`'s doc. */
  modelDiscovery: ModelDiscoveryState;
  /** Result of the most recent per-agent Test. Carries the `agentId` it
   *  belongs to so a card only renders its OWN result — without that, testing
   *  one agent and then selecting another would show the first agent's verdict
   *  under the second one's card. It carries the model too, for the same reason. */
  agentTest: AgentTestState;
  rescan: () => void;
  testConnection: (config: ByokConfig) => void;
  testAgent: (agentId: string, model?: string | undefined) => void;
  loadModels: (config: ByokConfig) => void;
  /** Returns `modelDiscovery` to `idle` and discards any `loadModels` response still in flight. Sends
   *  nothing. For a host that says discovery cannot run — see `ExecutionTab`'s `canDiscoverModels`. */
  resetModelDiscovery: () => void;
  canRescan: boolean;
  canTestAgent: boolean;
}

/** A rejected async edge's default message: the error's own text. */
function describeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Only a 401 from the provider says the key itself is wrong; a 403 can mean many things. */
function refusedKey({ outcome, config }: { outcome: unknown; config: ByokConfig }): { refusedKeyProviderId?: string } {
  const status = (outcome as { providerStatus?: unknown } | null | undefined)?.providerStatus;
  return status === 401 && config.providerId ? { refusedKeyProviderId: config.providerId } : {};
}

type DescribeProbeErrorRef = { readonly current: (error: unknown) => string };
type AliveRef = { readonly current: boolean };

/** True while mounted (async results are dropped after unmount); also clears the detection poll timer. */
function useAliveRef(detectionTimer: { current: ReturnType<typeof setTimeout> | undefined }): AliveRef {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(detectionTimer.current);
    };
  }, [detectionTimer]);
  return alive;
}

/** Local-agent detection / rescan, polling while the host reports discovery still pending. */
function useAgentDetection({ port, autoDetect, alive, detectionTimer }: {
  port: ExecutionPort;
  autoDetect: boolean;
  alive: AliveRef;
  detectionTimer: { current: ReturnType<typeof setTimeout> | undefined };
}) {
  const [agents, setAgents] = useState<readonly ExecutionCardAgent[]>([]);
  const [scan, setScan] = useState<AgentScanState>({ status: 'idle' });
  const detectionSettlement = useSettlementGeneration();

  const runDetection: (detect: () => Promise<readonly ExecutionCardAgent[]>) => void = useCallback(
    (detect: () => Promise<readonly ExecutionCardAgent[]>) => {
      clearTimeout(detectionTimer.current);
      const generation = detectionSettlement.next();
      const isCurrent = () => alive.current && detectionSettlement.isCurrent({ generation });
      detect().then(
        (found) => {
          if (!isCurrent()) return;
          const sorted = sortDetectedAgents({ agents: found });
          setAgents(sorted);
          setScan({ status: 'ok', count: sorted.filter((agent) => agent.installed).length });
          if (found.some(agent => agent.discoveryPending)) {
            detectionTimer.current = setTimeout(() => {
              if (isCurrent()) runDetection(port.detectLocalAgents.bind(port));
            }, 1000);
          }
        },
        (error: unknown) => {
          if (!isCurrent()) return;
          setScan({ status: 'error', message: describeErrorMessage(error) });
        },
      );
    },
    [port, detectionSettlement],
  );

  useEffect(() => {
    if (!autoDetect) return;
    setScan({ status: 'scanning' });
    runDetection(() => port.detectLocalAgents());
  }, [autoDetect, port, runDetection]);

  useEffect(() => port.subscribeAgentsRescan?.({
    onRescan: () => runDetection(() => port.detectLocalAgents()),
  }), [port, runDetection]);

  const rescan = useCallback(() => {
    const rescanFn = port.rescanLocalAgents;
    if (!rescanFn) return;
    setScan({ status: 'scanning' });
    runDetection(() => rescanFn.call(port));
  }, [port, runDetection]);

  return { agents, scan, rescan };
}

/** Provider connection test. */
function useConnectionTest({ port, alive, describeProbeErrorRef }: {
  port: ExecutionPort;
  alive: AliveRef;
  describeProbeErrorRef: DescribeProbeErrorRef;
}) {
  const [connectionTest, setConnectionTest] = useState<ConnectionTestState>({ status: 'idle' });
  const connectionTestSettlement = useSettlementGeneration();

  const testConnection = useCallback(
    (config: ByokConfig) => {
      const generation = connectionTestSettlement.next();
      const isCurrent = () => alive.current && connectionTestSettlement.isCurrent({ generation });
      setConnectionTest({ status: 'testing' });
      port.testConnection(config).then(
        (result) => {
          if (!isCurrent()) return;
          const message = result.message === undefined ? undefined : withoutKey({ message: result.message, apiKey: config.apiKey });
          setConnectionTest(
            result.ok
              ? { status: 'ok', message }
              : { status: 'error', message: message ?? 'Connection failed', ...refusedKey({ outcome: result, config }) },
          );
        },
        (error: unknown) => {
          if (!isCurrent()) return;
          const message = withoutKey({ message: describeProbeErrorRef.current(error), apiKey: config.apiKey });
          setConnectionTest({ status: 'error', message, ...refusedKey({ outcome: error, config }) });
        },
      );
    },
    [port, connectionTestSettlement],
  );

  return { connectionTest, testConnection };
}

/** Per-agent health check. */
function useAgentTestAction({ port, alive, localCli, agents }: {
  port: ExecutionPort;
  alive: AliveRef;
  localCli: LocalCliConfig | undefined;
  agents: readonly ExecutionCardAgent[];
}) {
  const [agentTest, setAgentTest] = useState<AgentTestState>({ status: 'idle' });
  const agentTestSettlement = useSettlementGeneration();

  useEffect(() => {
    if (!localCli || agentTest.status === 'idle') return;
    const agent = agents.find(candidate => candidate.id === localCli.agentId);
    if (agent && agentTestMatches({ agentTest, config: localCli, agent })) return;
    // Retire the request too, so switching back cannot revive a late response.
    agentTestSettlement.next();
    setAgentTest({ status: 'idle' });
  }, [agents, localCli, agentTest, agentTestSettlement]);

  const testAgent = useCallback(
    (agentId: string, model?: string | undefined) => {
      const run = port.testAgent;
      if (!run) return;
      const generation = agentTestSettlement.next();
      const isCurrent = () => alive.current && agentTestSettlement.isCurrent({ generation });
      const target = { agentId, model };
      setAgentTest({ status: 'testing', ...target });
      run.call(port, agentId, model).then(
        (result) => {
          if (!isCurrent()) return;
          setAgentTest(
            result.ok
              ? {
                  status: 'ok',
                  ...target,
                  message: result.message,
                  // Passed through (not derived) so `agentExecutableRepairState`
                  // can only ever act on what the host's own probe actually
                  // reported — see `ExecutionPort.testAgent`'s doc.
                  usedExecutableSource: result.usedExecutableSource,
                  detectedExecutablePath: result.detectedExecutablePath,
                }
              : {
                  status: 'error',
                  ...target,
                  message: result.message || 'The CLI test failed. Check the selected model and CLI sign-in, then try again.',
                },
          );
        },
        (error: unknown) => {
          if (!isCurrent()) return;
          setAgentTest({ status: 'error', ...target, message: describeErrorMessage(error) });
        },
      );
    },
    [port, agentTestSettlement],
  );

  return { agentTest, testAgent };
}

/** Optional model discovery for the selected provider. */
function useModelDiscovery({ port, alive, describeProbeErrorRef, onModelsDiscovered }: {
  port: ExecutionPort;
  alive: AliveRef;
  describeProbeErrorRef: DescribeProbeErrorRef;
  onModelsDiscovered: ModelDiscoveryListener | undefined;
}) {
  const discoveryListener = useRef(onModelsDiscovered);
  discoveryListener.current = onModelsDiscovered;
  const [modelDiscovery, setModelDiscovery] = useState<ModelDiscoveryState>({ status: 'idle' });
  const modelDiscoverySettlement = useSettlementGeneration();

  const loadModels = useCallback(
    (config: ByokConfig) => {
      const listModels = port.listModels;
      if (!listModels) return;
      const generation = modelDiscoverySettlement.next();
      const isCurrent = () => alive.current && modelDiscoverySettlement.isCurrent({ generation });
      setModelDiscovery({ status: 'loading' });
      listModels.call(port, config).then(
        (found) => {
          if (!isCurrent()) return;
          setModelDiscovery({ status: 'ok', models: found });
          discoveryListener.current?.({ request: config, models: found });
        },
        (error: unknown) => {
          // Error-reporting contract §3.2: non-blocking ≠ silent. The Model
          // field stays usable (the component still falls back to the
          // preset's `preferredModels` when `modelDiscovery.status !== 'ok'`)
          // but the failure itself is a real, renderable state — auth
          // failures, timeouts, and unreachable endpoints are all operator-
          // actionable and must not read as "this provider has no models."
          if (!isCurrent()) return;
          const message = withoutKey({ message: describeProbeErrorRef.current(error), apiKey: config.apiKey });
          setModelDiscovery({ status: 'error', message, ...refusedKey({ outcome: error, config }) });
        },
      );
    },
    [port, modelDiscoverySettlement],
  );

  const resetModelDiscovery = useCallback(() => {
    // Taking a new ticket is what discards a response still in flight: its `isCurrent()` goes false.
    modelDiscoverySettlement.next();
    setModelDiscovery({ status: 'idle' });
  }, [modelDiscoverySettlement]);

  return { modelDiscovery, loadModels, resetModelDiscovery };
}

/**
 * Owns the tab's async edges: local-agent detection, rescan, connection test,
 * and optional model discovery. Config state itself stays with the host — the
 * tab is controlled, so a host can persist to its own store on every change.
 *
 * Every async result is dropped if the hook unmounted first, so a slow probe
 * can't set state on a torn-down tree.
 */
export function useExecutionTab({
  port,
  localCli,
  autoDetect = true,
  describeProbeError = describeErrorMessage,
  onModelsDiscovered,
}: UseExecutionTabOptions): UseExecutionTabResult {
  /*
   * One monotonic ticket per async edge.
   *
   * `alive` alone is NOT enough: it only stops a result landing after UNMOUNT,
   * and says nothing about ORDER. Every edge here can be launched again before
   * the previous call settles — the operator switches provider mid-discovery,
   * clicks Test twice, rescans while a scan is running — and responses are not
   * guaranteed to return in the order they were sent. Without a ticket the
   * slower FIRST response lands last and overwrites the newer one, so the form
   * shows provider A's models under provider B, or A's failure hides B's
   * success. Only the newest ticket for an edge may write its state.
   */
  /** The host's describer as of the latest render — see `UseExecutionTabOptions.describeProbeError`. */
  const describeProbeErrorRef = useRef(describeProbeError);
  describeProbeErrorRef.current = describeProbeError;

  // The timer lives with detection but the unmount effect must run first, so it is created here.
  const detectionTimerHolder = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const alive = useAliveRef(detectionTimerHolder);
  const detection = useAgentDetection({ port, autoDetect, alive, detectionTimer: detectionTimerHolder });
  const { connectionTest, testConnection } = useConnectionTest({ port, alive, describeProbeErrorRef });
  const { agentTest, testAgent } = useAgentTestAction({ port, alive, localCli, agents: detection.agents });
  const { modelDiscovery, loadModels, resetModelDiscovery } = useModelDiscovery({ port, alive, describeProbeErrorRef, onModelsDiscovered });

  return {
    agents: detection.agents,
    scan: detection.scan,
    connectionTest,
    modelDiscovery,
    agentTest,
    rescan: detection.rescan,
    testConnection,
    testAgent,
    loadModels,
    resetModelDiscovery,
    canRescan: typeof port.rescanLocalAgents === 'function',
    canTestAgent: typeof port.testAgent === 'function',
  };
}
