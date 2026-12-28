import { runToolScript, type ScriptToolCall } from '@jini-ai/sandbox/tool-script';
import { PackagePathViolation } from '../package-paths.js';
import type { TrustedPluginPackage } from '../trusted-plugin-files.js';
import type { AgentPluginToolModule, LoadedAgentPluginTool } from './definition.js';
import type { AgentPluginToolDescriptor } from './manifest.js';

const sandboxedSources = new WeakMap<AgentPluginToolModule, string>();

export function sameToolImplementation(left: AgentPluginToolModule, right: AgentPluginToolModule): boolean {
  const source = sandboxedSources.get(left);
  return left === right || (source !== undefined && source === sandboxedSources.get(right));
}

function readState(call: ScriptToolCall, state: Parameters<AgentPluginToolModule['invoke']>[0]['capabilities']['state']) {
  const { key } = call.input;
  // Keep connection credentials, network effects, and writes out of this read-only ABI.
  if (call.toolId !== 'state.get' || typeof key !== 'string') throw new Error('This sandbox capability is unavailable.');
  return state.get({ key });
}

function createSandboxedModule(source: string): AgentPluginToolModule {
  const module: AgentPluginToolModule = {
    invoke: ({ input, capabilities, signal }) => runToolScript({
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
}): Promise<LoadedAgentPluginTool | string> {
  const refusal = (reason: string) => `agent tool '${descriptor.name}' from '${plugin.pluginId}' was not loaded: ${reason}`;
  // This ABI can only read plugin state. Write approvals need a separate disclosure ABI.
  if (descriptor.effect !== 'read') return refusal('a sandboxed tool must declare a read effect');
  if (!plugin.readPageText) return refusal('the package does not have an active bounded file reader');
  try {
    const source = await plugin.readPageText({ filename: descriptor.module });
    return { descriptor, pluginId: plugin.pluginId, module: createSandboxedModule(source) };
  } catch (error) {
    // Distinguish containment refusals without copying the filesystem path.
    if (error instanceof PackagePathViolation) return refusal('the sandboxed tool path is outside its package');
    return refusal('the sandboxed tool file could not be read');
  }
}
