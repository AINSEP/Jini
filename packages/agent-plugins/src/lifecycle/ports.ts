import type { WorkspaceMigrationOwnership } from '../../core/persistent-state.js';
import type { Clock, IdGenerator } from "@jini-ai/core/primitives";
import type { AtomicFileWriterPort, BootIdentity, FileLockPort } from "@jini-ai/core/contracts/runtime";
import type { AgentPluginServerMetadataReader, LegacyAgentPluginIdentity, LegacyMcpAliases } from './manifest.js';
import type { AgentPluginDeliveryMode } from './types.js';
import type { AgentPluginLayoutPort, InstalledAgentPlugin } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";

/** Native Node filesystem ABI, narrowed to the operations used by lifecycle.
 * Inject instrumented fs/promises effects directly; native handles are never rewrapped. */
export type FilesystemPort = Pick<typeof import('node:fs/promises'),
  'chmod' | 'mkdir' | 'mkdtemp' | 'open' | 'readdir' | 'readFile' | 'rename' |
  'rm' | 'rmdir' | 'stat' | 'lstat' | 'realpath' | 'unlink'>;
export type AgentPluginFetchPort = (required: { readonly url: string }, optional?: RequestInit) => Promise<Response>;
export type AgentPluginClockPort = Clock & {
  monotonicMs(): number;
  sleep(required: { readonly ms: number }): Promise<void>;
  /** The pause between background recovery attempts. A host binds a wait that does not keep its process
   *  alive (an unref'd timer), so a retry never delays process exit; absent = `sleep`. */
  sleepInBackground?(required: { readonly ms: number }): Promise<void>;
};
export type AgentPluginIdsPort = IdGenerator & { random(): number };
export interface AgentPluginProcessPort {
  readonly pid: number;
  readonly platform: NodeJS.Platform;
  hostname(required: Record<string, never>): string;
  isAlive(required: { readonly pid: number }): boolean;
  /** The kernel boot this process runs in, recorded in every lock it takes. Without it a lock left by
   * a killed process is never provably this machine's once the hostname's spelling changes (macOS
   * `name.lan`/`name.local`), and a never-ageing plugin state lock then wedges every boot. */
  bootIdentity?(): BootIdentity | undefined;
}
/** The host implements federation in its own composition layer. No MCP dependency is required. */
export interface AgentPluginMcpProvisioningPort {
  provision(required: { readonly workspaceId: string; readonly installed: InstalledAgentPlugin }): Promise<void>;
  setEnabled(required: { readonly workspaceId: string; readonly pluginId: string; readonly enabled: boolean }): Promise<void>;
  remove(required: { readonly workspaceId: string; readonly pluginId: string }): Promise<void>;
  notifyRosterChanged(required: { readonly workspaceId: string }): Promise<void>;
}
export interface AgentPluginOutboundGuardPort {
  /** Must reject forbidden destinations before every request, including each redirect. A fetch
   * adapter that pins DNS at connection time is responsible for preventing DNS rebinding. */
  assertAllowed(required: { readonly url: string }): Promise<void>;
}
/** Admits one publisher identity, then publishes it by running `run`. */
export type AgentPluginIdentityAdmission = <T>(required: { id: string; localId: string; run: () => Promise<T> }, optional?: Record<string, never>) => Promise<T>;

export interface AgentPluginLifecyclePorts {
  /** Revoke live approval leases under the same lock as uninstall. */
  readonly approvalScopes?: { revoke(required: { pluginId: string; workspaceId: string }): void } | undefined;
  /** Observe a real activation transition after the serialized durable write. No config is exposed. */
  readonly onActivationChanged?: ((required: { pluginId: string; workspaceId: string; enabled: boolean; actor: string }, optional: Record<string, never>) => void) | undefined;
  /** Optional host admission serializes cross-kind identity checking and publication. */
  readonly identityAdmission?: AgentPluginIdentityAdmission | undefined;
  /** Optional batched form of `identityAdmission`, used by a batched install and bundled seeding so
   * the host reads its installed identities once per batch. `admit` takes the place of
   * `identityAdmission` inside `run`; the host holds its identity lock until `run` settles. */
  readonly identityAdmissionBatch?: (<T>(required: { run: (admit: AgentPluginIdentityAdmission) => Promise<T> }, optional?: Record<string, never>) => Promise<T>) | undefined;
  /** Identity warnings include pluginId so the host can deduplicate repeated package indexes. */
  readonly onEvent?: ((required: { readonly event: string; readonly message: string; readonly pluginId?: string }) => void) | undefined;
  /** The host owns tool names and supports explicit skill/file pointers as well as default instructions. */
  readonly formatPluginToolPointer: (required: { readonly pluginId: string; readonly skill?: string; readonly file?: string }, optional?: Record<string, never>) => string;
  /** @deprecated Bundled plugins now seed enabled without an ID list. */
  readonly seededEnabledPluginIds?: ReadonlySet<string>;
  /** Retired bundled plugin id -> the bundled plugin(s) that absorbed it (`retire-bundled.ts`). */
  readonly retiredBundledPlugins: ReadonlyMap<string, string | readonly string[]>;
  readonly bundledArchiveMagic: string;
  readonly filesystem: FilesystemPort;
  /** Exclusive file lock; the host binds it (`@jini-ai/node-adapters/agent-plugins`), never defaulted here. */
  readonly fileLock: FileLockPort<FilesystemPort>;
  /** Atomic JSON writer for the update journal; bound by the host like `fileLock`. */
  readonly atomicWriter: Pick<AtomicFileWriterPort<FilesystemPort>, 'writeJson'>;
  readonly clock: AgentPluginClockPort;
  readonly ids: AgentPluginIdsPort;
  readonly process: AgentPluginProcessPort;
  readonly layout: AgentPluginLayoutPort;
  readonly productName: string;
  /** This host's own `extensions` key in plugin.json (README "Extension namespaces"). A plugin
   * declares one entry per host it supports; the lifecycle reads only this key and never assumes
   * a particular host's. Publisher ids are kept as declared: no alias, no rewrite between keys. */
  readonly extensionNamespace: string;
  /** Host boot policy may migrate every workspace before seeding the requested workspace.
   * A failure refuses all publication; absent uses the owner's single-workspace migration. */
  /** `ownership`, when present, proves the caller already holds this workspace's migration lock: run
   * the migration under it (`migratePluginLayout`'s `ownership`), never acquire it again. */
  readonly migrateBeforeSeed?: ((required: { readonly layout: AgentPluginLayoutPort; readonly workspaceId: string }, optional: { readonly ownership?: WorkspaceMigrationOwnership }) => Promise<{ readonly complete: boolean }>) | undefined;
  /** Host-facing recovery instructions; the bundled refusal and its security gate remain owned here. */
  readonly formatBundledUninstallRecovery?: ((required: { readonly pluginId: string }, optional: Record<string, never>) => string) | undefined;
  readonly readServerMetadata?: AgentPluginServerMetadataReader | undefined;
  readonly legacyIdentity?: LegacyAgentPluginIdentity | undefined;
  readonly legacyMcpAliases?: LegacyMcpAliases | undefined;
  /** For a host that signs in through a plugin's local proxy. By default a server named as an OAuth
   * `proxyServer` is not provisioned, and a row the plugin created for it earlier is turned off. */
  readonly includeLoginProxyServers?: boolean | undefined;
  readonly deliveryMode: AgentPluginDeliveryMode;
  readonly mcpProvisioning: AgentPluginMcpProvisioningPort;
  readonly fetch: AgentPluginFetchPort;
  readonly outboundGuard: AgentPluginOutboundGuardPort;
}

/** Application policy/effects are required; observers and metadata translators are optional. */
export type AgentPluginLifecycleRequired = Omit<AgentPluginLifecyclePorts, 'approvalScopes' | 'onActivationChanged' | 'onEvent' | 'readServerMetadata' | 'legacyMcpAliases' | 'legacyIdentity' | 'migrateBeforeSeed' | 'formatBundledUninstallRecovery' | 'identityAdmission' | 'identityAdmissionBatch' | 'includeLoginProxyServers'>;
export type AgentPluginLifecycleOptional = Pick<AgentPluginLifecyclePorts, 'approvalScopes' | 'onActivationChanged' | 'onEvent' | 'readServerMetadata' | 'legacyMcpAliases' | 'legacyIdentity' | 'migrateBeforeSeed' | 'formatBundledUninstallRecovery' | 'identityAdmission' | 'identityAdmissionBatch' | 'includeLoginProxyServers'>;
