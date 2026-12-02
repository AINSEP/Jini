/** Host-owned identity, never derived from model arguments. */
export interface PluginCallScope {
  readonly workspaceId: string;
  readonly pluginId: string;
  readonly archiveDigest: string;
  readonly server: string;
  readonly tool: string;
}
declare const grantBrand: unique symbol;
/** No serializable credential material; accepted only by the owner that issued it. */
export interface PluginCredentialGrant { readonly [grantBrand]: true }
export interface PluginStdioRequest extends PluginCallScope {
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly signal: AbortSignal;
}
export interface PluginStdioRevision {
  readonly pluginId: string;
  readonly archiveDigest: string;
  readonly packageRoot: string;
  /** Server entries read from this installed revision's trusted declaration. */
  readonly entries: Readonly<Record<string, string>>;
}
/** Structurally compatible with federation's ResolvedStdioLaunch. */
export interface PluginStdioLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly launchEnv: Readonly<Record<string, string>>;
}
export interface PluginStdioSession {
  callTool(required: { name: string; arguments: Readonly<Record<string, unknown>> }, optional: { signal: AbortSignal }): Promise<unknown>;
  close(required: Record<string, never>): Promise<void>;
}
export interface PluginStdioPorts {
  /** Fresh activation/trust lookup using existing lifecycle ownership; null means refused. */
  readonly resolveRevision: (required: { scope: PluginCallScope }) => Promise<PluginStdioRevision | null>;
  /** Bind lifecycle.assertContainedOnDisk; it checks real filesystem containment, including symlinks. */
  readonly assertContained: (required: { packageRoot: string; entryPath: string }) => Promise<string>;
  /** Host vault resolution. Environment lives for one child, never a persistent connection row. */
  readonly credentialEnv: (required: { scope: PluginCallScope; credentialRef: string }) => Promise<Readonly<Record<string, string>>>;
  /** Bind existing federation connect/spawn. Apply host limits and tool admission for scope.tool.
   * The transport must scrub child stderr using launch.env values before logging. */
  readonly open: (required: { scope: PluginCallScope; launch: PluginStdioLaunch }) => Promise<PluginStdioSession>;
  readonly runtime: { readonly command: string; readonly launchEnv: Readonly<Record<string, string>> };
}
