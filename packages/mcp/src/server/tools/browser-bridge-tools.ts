import { createToolRegistry, ToolInputError, type Principal, type ToolDescriptor, type ToolRegistry } from '@jini-ai/core';
import type { FederatedMcpConnectionConfig, McpSessionPort } from '../../federation/ports.js';
import { buildFederatedMcpRegistrations, federateSession, type FederatedRegistrationResult, type FederationDeps } from '../../federation/registrations.js';
import { gatewayOnlyDescriptor } from './tool-catalog-tools.js';

type Pad = Record<string, never>;
type Run<Scope> = { runId: string; scope: Scope | null; principal: Principal };

export interface BrowserBridgeToolsInput<Executor> {
  /** Already connected by the host, which owns deadlines and teardown. */
  readonly bridge: McpSessionPort;
  readonly config: FederatedMcpConnectionConfig;
  readonly deps: FederationDeps;
  readonly nativeToolIds: ReadonlySet<string>;
  /** Inject the normal daemon executor; the run view owns authorization and routing. */
  readonly createExecutor: (input: { registry: ToolRegistry }) => Executor;
}

interface PreparedBrowserTools<Executor> {
  readonly descriptors: readonly ToolDescriptor[];
  readonly executor: Executor;
  readonly report: FederatedRegistrationResult['report'];
}

export interface BrowserBridgeTools<Executor> {
  /** Supply to the host's createRunToolViews prepareRun for this bridge's owning run. */
  prepareRun(required: Pad, options?: { signal?: AbortSignal }): Promise<PreparedBrowserTools<Executor>>;
  /** Only the trusted host may switch the underlying browser and replace the run view. */
  switchBrowser<Scope>(input: {
    readonly run: Run<Scope>;
    readonly views: {
      prepare(input: Run<Scope>, options: {
        replace: (run: Run<Scope>, options?: { signal?: AbortSignal }) => Promise<PreparedBrowserTools<Executor>>;
      }): Promise<void>;
    };
    /** Open a target-bound candidate without retargeting the active bridge. The host owns both handles. */
    readonly switchBrowser: (required: Pad, optional?: { signal?: AbortSignal }) => Promise<McpSessionPort>;
  }): Promise<void>;
}

function bridgeForView({ bridge, signal }: { bridge: McpSessionPort; signal: AbortSignal | undefined }): McpSessionPort {
  return {
    listTools: () => bridge.listTools(),
    close: input => bridge.close(input),
    callTool: (input, options) => {
      // A call waiting on permission must not reach a browser that replaced its admitted view.
      signal?.throwIfAborted();
      options?.signal?.throwIfAborted();
      return bridge.callTool(input, options);
    },
  };
}

async function prepareBrowserTools<Executor>(
  { bridge, config, deps, nativeToolIds, createExecutor }: BrowserBridgeToolsInput<Executor>,
  { signal }: { signal?: AbortSignal } = {},
): Promise<PreparedBrowserTools<Executor>> {
  const { registrations, report } = await federateSession({
    session: bridgeForView({ bridge, signal }), config, nativeToolIds, deps,
    // A remote hint cannot promote a browser action into the reviewed read grant.
    buildRegistrations: input => buildFederatedMcpRegistrations(input, { reviewedReadsOnly: true, browser: true }),
  });
  const registry = createToolRegistry({});
  for (const registration of registrations) registry.register(registration);
  // Do not pin browser-specific schemas in the MCP server beyond this run view.
  const descriptors = registry.list({}).map(descriptor => gatewayOnlyDescriptor({ descriptor }));
  return { descriptors, executor: createExecutor({ registry }), report };
}

/**
 * Bind one reviewed browser session to the existing discovery tools and delegated executor.
 * Compose a new run binding for a different session so old tool ids never target the new browser.
 * A trusted switch now replaces the view even if the bridge stays connected.
 * This requires a target-bound handle for each browser, even if those handles share a transport.
 */
export function bindBrowserBridgeTools<Executor>(input: BrowserBridgeToolsInput<Executor>): BrowserBridgeTools<Executor> {
  let switching = false;
  return {
    prepareRun: (_required, options = {}) => prepareBrowserTools(input, options),
    async switchBrowser({ views, run, switchBrowser }) {
      if (switching) throw new ToolInputError({ message: 'This browser is already switching.' });
      switching = true;
      try {
        // Release aborts the old executor before the bridge can point at a different browser.
        // To stage safely, discover through a separate handle rather than retargeting the old one.
        await views.prepare(run, { replace: async (_run, options = {}) => {
          // Discover before retiring the old executor. A failed discovery leaves its target untouched.
          const bridge = await switchBrowser({}, options);
          options.signal?.throwIfAborted();
          return prepareBrowserTools({ ...input, bridge }, options);
        } });
      } finally {
        switching = false;
      }
    },
  };
}
