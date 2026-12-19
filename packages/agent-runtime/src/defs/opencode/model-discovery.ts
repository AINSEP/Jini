import type { ModelConfigAdapter } from '../../model-discovery-config-types.js';
import { join } from 'node:path';
import { json, parseSettingsJson, qualified, scalar } from '../../model-discovery-config-types.js';

export function parseOpenCodeRecentModel(
  { model }: { model: unknown },
  _optional: Record<string, never> = {},
): string | undefined {
  if (!Array.isArray(model)) return scalar({ value: model });
  const first = model[0] as { providerID?: unknown; modelID?: unknown } | undefined;
  return qualified({ provider: scalar({ value: first?.providerID }), id: scalar({ value: first?.modelID }) });
}

export const opencodeModelConfig: ModelConfigAdapter = {
  files: ({ env, user, configHome, root, local }) => [json({ path: join(env.XDG_STATE_HOME || user('.local/state'), 'opencode/model.json') }, { key: 'recent' }), json({ path: join(configHome, 'opencode/opencode.json') }), json({ path: join(configHome, 'opencode/opencode.jsonc') }), json({ path: root('opencode.json') }), json({ path: root('opencode.jsonc') }), json({ path: local('opencode.json') }), json({ path: local('opencode.jsonc') })],
  projectRoot: true,
  inlineConfigEnv: 'OPENCODE_CONFIG_CONTENT',
};

/** Ask OpenCode to apply its own layer precedence, substitutions, and project-config policy. */
export async function probeOpenCodeConfiguredProviders({ context, deps, signal }: {
  context: import('@jini-ai/core/contracts/agents').ModelDiscoveryContext;
  deps: import('@jini-ai/core/contracts/agents').ModelDiscoveryDeps;
  signal: AbortSignal;
}, _optional: Record<string, never> = {}): Promise<readonly import('@jini-ai/core/contracts/agents').ConfiguredModelProvider[] | undefined> {
  const { stdout } = await deps.process.run({ context, args: ['debug', 'config'], signal, timeoutMs: 2_000 });
  const settings = parseSettingsJson({ raw: stdout });
  // Unavailable or malformed output must never become evidence of an empty provider map.
  if (!settings) return undefined;
  const providers = settings.provider;
  if (providers === undefined) return [];
  // The native schema uses a keyed object. Never copy provider options (which can hold secrets).
  if (!providers || typeof providers !== 'object' || Array.isArray(providers)) return undefined;
  return Object.keys(providers).sort().map(id => ({ id, source: 'config-file' }));
}
