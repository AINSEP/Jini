/** @file Codex definition config. A host policy that only the Codex definition reads; it never enters a
 * neutral contract (owner rule: vendor code lives with its vendor). Environment defaults are read at native composition. */
export interface CodexDefOptions {
  /** Pass `--disable plugins` to every Codex run. */
  readonly disablePlugins?: boolean;
  /** Absolute directory for the app-owned state index, passed as a CLI config override. */
  readonly sqliteHome?: string;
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
