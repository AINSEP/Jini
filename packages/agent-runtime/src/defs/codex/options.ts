/** @file Codex definition config. A host policy that only the Codex definition reads; it never enters a
 * neutral contract (owner rule: vendor code lives with its vendor). Environment defaults are read at native composition. */
import { resolve } from 'node:path';

export interface CodexDefOptions {
  /** Pass `--disable plugins` to every Codex run. */
  readonly disablePlugins?: boolean;
  /** Absolute directory for the app-owned state index, passed as a CLI config override. */
  readonly sqliteHome?: string;
  /** App-owned store configured at native composition, before a host decorates the binding. */
  readonly sessionStoreDirectory?: string;
  /** Keep rollouts and their index in a host-owned profile while staging private per-run config. */
  readonly profileState?: CodexProfileState;
}

export interface CodexProfileState {
  /** A stable private directory, shared by all launches and resumes of this profile. */
  readonly directory: string;
  /** Native file login directory. Omit to use the effective operator home for each launch. */
  readonly authHome?: string;
}

/** Explicit host/run policy wins; this is the environment default native composition falls back to. */
export function codexDefOptionsFromEnv(required: { env: Record<string, string | undefined> }, _optional: Record<string, never> = {}): CodexDefOptions {
  return { disablePlugins: required.env.CODEX_DISABLE_PLUGINS === '1' };
}
/** The host owns its data root; only the runtime knows the native directory layout. */
export function codexOptionsWithAppStore({ codex }: { codex: CodexDefOptions },
  { appDataDir, codexSessionStoreDir }: { appDataDir?: string | undefined; codexSessionStoreDir?: string | undefined } = {},
): CodexDefOptions {
  if (codexSessionStoreDir !== undefined) return { ...codex, sessionStoreDirectory: codexSessionStoreDir };
  if (appDataDir === undefined || codex.profileState || codex.sessionStoreDirectory !== undefined) return codex;
  return { ...codex, sessionStoreDirectory: resolve(appDataDir, 'codex-state') };
}
