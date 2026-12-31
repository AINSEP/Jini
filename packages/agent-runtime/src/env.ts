/**
 * @module env
 * Build proxy-aware spawn environment from inherited and per-agent configured values. Disable
 * OpenCode/MiMo project-config discovery so an automatic install cannot corrupt the host workspace.
 * The shared platform helpers own proxy merging. Host-specific profile forwarding, analytics
 * identity and trace correlation enter through perAgentEnv; sandbox wiring enters through
 * sandboxOverlay. The engine must not import a product's config/sandbox subsystems or env names.
 */
import os from 'node:os';
import { join } from 'node:path';
import { mergeProxyAwareEnv, resolveSystemProxyEnv } from '@jini-ai/platform/proxy-env';
import { expandConfiguredEnv } from './paths.js';
import { isolatedOpenCodePermissions, type OpenCodeLaunchPolicy } from './defs/opencode/mcp-config.js';
import { resolveAmrOpenCodeExecutable } from './executables.js';

type RuntimeEnvMap = NodeJS.ProcessEnv | Record<string, string>;

export interface SpawnEnvHooks {
  /**
   * Per-agent env customization (e.g. vela/AMR profile forwarding,
   * analytics identity, a routed model's endpoint override). Called after
   * the proxy-aware merge and built-in housekeeping, before `sandboxOverlay`.
   * Return a partial env to merge in, or nothing to leave `env` as-is
   * (mutating `env` directly is also fine — it's a live object).
   */
  perAgentEnv?: (requiredArgs: { agentId: string; env: NodeJS.ProcessEnv }) => NodeJS.ProcessEnv | void;
  /**
   * Applied last, after all other env composition. A host with a
   * sandboxed/jailed spawn mode plugs its own env constraints in here.
   */
  sandboxOverlay?: (requiredArgs: { env: NodeJS.ProcessEnv }) => NodeJS.ProcessEnv;
}

/**
 * AMR housekeeping. `execAgentFile` REPLACES the child environment (execFile with `env`
 * set), so anything missing here is genuinely absent for the AMR CLI.
 */
function backfillAmrEnv({ env }: { env: NodeJS.ProcessEnv }): void {
  // `vela model list` resolves its config home up front and exits
  // non-zero with "$HOME is not defined" when HOME is unset. Backfill
  // HOME from the OS so the authoritative catalog call is never silently
  // decapitated by a missing home dir.
  if (!env.HOME?.trim()) {
    const home = os.homedir();
    if (home) env.HOME = home;
  }
  if (!env.VELA_OPENCODE_BIN?.trim()) {
    const opencodeBin = resolveAmrOpenCodeExecutable({  }, { env: env });
    if (opencodeBin) env.VELA_OPENCODE_BIN = opencodeBin;
  }
}

/**
 * Strip the parent's server-identity keys and force project-config discovery off unless the
 * caller already set the disable flag to a non-blank value.
 */
function isolateProjectConfig({ env, identityKeys, disableKey }: { env: NodeJS.ProcessEnv; identityKeys: readonly string[]; disableKey: string }): void {
  const keysUpper = new Set(identityKeys.map(key => key.toUpperCase()));
  for (const key of Object.keys(env)) {
    if (keysUpper.has(key.toUpperCase())) delete env[key];
  }
  if (!env[disableKey]?.trim()) {
    env[disableKey] = 'true';
  }
}

/** Built-in per-agent housekeeping, applied before the host's `perAgentEnv` hook. */
export function applyAgentHousekeeping({ env, agentId }: { env: NodeJS.ProcessEnv; agentId: string }): void {
  switch (agentId) {
    case 'amr':
      backfillAmrEnv({ env });
      return;
    case 'opencode-acp':
    case 'opencode':
      // OpenCode is bun-based and, left to its defaults, walks up from its
      // cwd to the nearest project root and runs `bun install` there at
      // startup to set up local plugins. When that root is a pnpm workspace
      // (the host's own repo, or a project nested inside it), the install
      // replaces the pnpm `.pnpm` store with a bun `node_modules/.bun` +
      // `bun.lock` and breaks the workspace. Disable project-config
      // discovery (and its install) so OpenCode only honors the config
      // injected via `OPENCODE_CONFIG_CONTENT`.
      isolateProjectConfig({ env, identityKeys: ['OPENCODE', 'OPENCODE_PID', 'OPENCODE_RUN_ID', 'OPENCODE_SERVER_PASSWORD'], disableKey: 'OPENCODE_DISABLE_PROJECT_CONFIG' });
      return;
    case 'mimo':
      // MiMo builds on the same toolchain as OpenCode and has the same
      // workspace-corruption risk. Disable project-config discovery so MiMo
      // only honors the config injected through `MIMOCODE_CONFIG_CONTENT`.
      isolateProjectConfig({ env, identityKeys: ['MIMOCODE', 'MIMOCODE_PID', 'MIMOCODE_RUN_ID', 'MIMOCODE_SERVER_PASSWORD'], disableKey: 'MIMOCODE_DISABLE_PROJECT_CONFIG' });
      return;
  }
}

/** Isolate all OpenCode configuration sources that belong to the current user. */
export function isolatedOpenCodeEnv({ env, home, providers, policy, keyProvider }: {
  keyProvider?: string | undefined;
  env: NodeJS.ProcessEnv; home: string; providers: Readonly<Record<string, unknown>>; policy: OpenCodeLaunchPolicy;
}, _options = {}): NodeJS.ProcessEnv {
  const ownedKeys = new Set(['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']);
  const isolated = Object.fromEntries(Object.entries(env).filter(([key]) => {
    // The run environment already holds only delegated credentials. Keep this one for its admitted provider.
    if (key === 'OPENCODE_API_KEY') return keyProvider !== undefined && Object.hasOwn(providers, keyProvider);
    const upper = key.toUpperCase();
    return !ownedKeys.has(upper) && upper !== 'OPENCODE' && !upper.startsWith('OPENCODE_');
  }));
  return {
    ...isolated,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_STATE_HOME: join(home, 'state'),
    XDG_CACHE_HOME: join(home, 'cache'),
    OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
    // Pure mode loads no plugin, the delete approval hook included, so a run that allows tools can not
    // use it. Its private home and disabled project configuration hold no plugin of their own.
    ...(policy.permissionMode === 'bypass' ? {} : { OPENCODE_PURE: 'true' }),
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ provider: providers, enabled_providers: Object.keys(providers), permission: isolatedOpenCodePermissions(policy) }),
  };
}

export function spawnEnvForAgent({ agentId, baseEnv }: { agentId: string; baseEnv: RuntimeEnvMap }, { configuredEnv = {}, systemProxyEnv = resolveSystemProxyEnv(), hooks = {} }: { configuredEnv?: unknown; systemProxyEnv?: RuntimeEnvMap; hooks?: SpawnEnvHooks } = {}
): NodeJS.ProcessEnv {
  const expandedConfiguredEnv = expandConfiguredEnv({ configuredEnv: configuredEnv });
  const env = mergeProxyAwareEnv({ platform: process.platform, sources: [systemProxyEnv, baseEnv, expandedConfiguredEnv] });

  applyAgentHousekeeping({ env, agentId });

  const perAgentOverrides = hooks.perAgentEnv?.({ agentId: agentId, env: env });
  if (perAgentOverrides) Object.assign(env, perAgentOverrides);

  return hooks.sandboxOverlay ? hooks.sandboxOverlay({ env: env }) : env;
}
