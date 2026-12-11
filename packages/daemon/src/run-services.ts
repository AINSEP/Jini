import { withToolCallObservability, type ToolCallObservability, type ToolFailureReporter } from './tool-recovery/observability.js';
import { createToolRegistry, type ToolRegistry } from '@jini-ai/core';
import { createAgentExecutor, type AgentExecutor } from './agent-executor/index.js';
import type { RunLifecycle } from './run-lifecycle.js';
import { createToolExecutor } from './tool-executor.js';
import type { ToolExecutor } from './tool-executor-types.js';

type AgentExecutorBinding = Omit<Parameters<typeof createAgentExecutor>[0], 'lifecycle'>;
type AgentExecutorOptions = NonNullable<Parameters<typeof createAgentExecutor>[1]>;
type ToolExecutorOptions = NonNullable<Parameters<typeof createToolExecutor>[1]>;

export interface DaemonRunServices {
  readonly registry: ToolRegistry;
  readonly toolExecutor: ToolExecutor;
  bindAgentExecutor(required: AgentExecutorBinding, optional?: AgentExecutorOptions): AgentExecutor;
}

/**
 * Pair a registry with its tool executor and bind agent executors to the host's lifecycle.
 * @param required - The caller-owned lifecycle, already configured for its storage and tracing.
 * @param optional - Tool-executor options and an explicit agent-executor test seam.
 * @returns The paired services. Registrations added later are resolved at execution time.
 */
export function createDaemonRunServices(
  { lifecycle }: { readonly lifecycle: RunLifecycle },
  { toolExecutorOptions = {}, makeAgentExecutor = createAgentExecutor, routeToolExecutor, toolFailureReporter, toolCallObservability }: {
    readonly toolExecutorOptions?: ToolExecutorOptions;
    readonly toolFailureReporter?: ToolFailureReporter;
    readonly toolCallObservability?: ToolCallObservability;
    /** Wrap the local gate with run-scoped routing; remote descriptors never enter this registry. */
    readonly routeToolExecutor?: (required: { local: ToolExecutor; registry: ToolRegistry }) => ToolExecutor;
    readonly makeAgentExecutor?: typeof createAgentExecutor;
  } = {},
): DaemonRunServices {
  const registry = createToolRegistry({});
  const reporter = toolFailureReporter ?? toolExecutorOptions.failureReporting?.reporter;
  const raw = createToolExecutor({ registry }, { ...toolExecutorOptions, failureReporting: { reporter } });
  const local = toolCallObservability && reporter
    ? withToolCallObservability({ inner: raw, reporter, observability: toolCallObservability }, { isRegisteredTool: ({ toolId }) => registry.has({ toolId }) })
    : raw;
  const toolExecutor = routeToolExecutor ? routeToolExecutor({ local, registry }) : local;
  return {
    registry,
    toolExecutor,
    bindAgentExecutor: (required, optional = {}) => makeAgentExecutor({ ...required, lifecycle }, optional),
  };
}
