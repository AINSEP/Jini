import type { TrustedPluginPackage } from '../trusted-plugin-files.js';
import type { AgentPluginToolModule, LoadedAgentPluginTool } from './definition.js';
import type { AgentPluginToolDescriptor } from './manifest.js';


/** A JSON tool call yielded by a sandboxed script. */
export interface SandboxScriptCall {
  readonly toolId: string;
  readonly input: Record<string, unknown>;
}

/** Isolated interpreter the host binds, such as `runToolScript` from `@jini-ai/sandbox/tool-script`. */
export type SandboxScriptRunner = (required: {
  source: string;
  input: unknown;
  signal: AbortSignal;
  invoke: (call: SandboxScriptCall) => Promise<unknown>;
}) => Promise<unknown>;

const sandboxedSources = new WeakMap<AgentPluginToolModule, string>();

export function sameToolImplementation(left: AgentPluginToolModule, right: AgentPluginToolModule): boolean {
  const source = sandboxedSources.get(left);
  return left === right || (source !== undefined && source === sandboxedSources.get(right));
}

function readState(call: SandboxScriptCall, state: Parameters<AgentPluginToolModule['invoke']>[0]['capabilities']['state']) {
  const { key } = call.input;
  // Keep connection credentials, network effects, and writes out of this read-only ABI.
  if (call.toolId !== 'state.get' || typeof key !== 'string') throw new Error('This sandbox capability is unavailable.');
  return state.get({ key });
}

function createSandboxedModule(source: string, runScript: SandboxScriptRunner): AgentPluginToolModule {
  const module: AgentPluginToolModule = {
    invoke: ({ input, capabilities, signal }) => runScript({
      source, input, signal: signal ?? new AbortController().signal,
      invoke: call => readState(call, capabilities.state),
    }),
  };
  sandboxedSources.set(module, source);
  return Object.freeze(module);
}

/** The installed package must pass the same activation and bundled-digest gates as host modules. */
export async function loadSandboxedReadTool({ plugin, descriptor }: {
  plugin: TrustedPluginPackage; descriptor: AgentPluginToolDescriptor;
}, { runScript }: { readonly runScript?: SandboxScriptRunner | undefined } = {}): Promise<LoadedAgentPluginTool | string> {
  const refusal = (reason: string) => `agent tool '${descriptor.name}' from '${plugin.pluginId}' was not loaded: ${reason}`;
  // This ABI can only read plugin state. Write approvals need a separate disclosure ABI.
  if (descriptor.effect !== 'read') return refusal('a sandboxed tool must declare a read effect');
  if (!plugin.readPageText) return refusal('the package does not have an active bounded file reader');
  if (!runScript) return refusal('the host has not supplied a sandbox script runner');
  try {
    const source = await plugin.readPageText({ filename: descriptor.module });
    return { descriptor, pluginId: plugin.pluginId, module: createSandboxedModule(source, runScript) };
  } catch (error) {
    // Distinguish containment refusals without copying the filesystem path. Matched by class name so
    // this universal entry does not load the Node-only path module.
    if (error instanceof Error && error.constructor.name === 'PackagePathViolation') return refusal('the sandboxed tool path is outside its package');
    return refusal('the sandboxed tool file could not be read');
  }
}
