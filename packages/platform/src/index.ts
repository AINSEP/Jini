/**
 * @module @jini-ai/platform
 *
 * Root barrel for generic OS/platform primitives. This file adds no behavior —
 * it only re-exports the public surface from the cohesive sibling modules:
 *
 * - `command`    — cross-platform command-invocation construction.
 * - `process`    — process lifecycle, stamps, snapshots, and stop escalation.
 * - `proxy-env`  — system proxy discovery and proxy-aware env merging.
 * - `fs`         — filesystem containment, atomic copy, removal, log tails.
 * - `http`       — HTTP readiness polling.
 * - `fetch-with-timeout` — the shared `AbortSignal`-timeout wrapper every outbound `fetch()` call
 *   in this monorepo is meant to go through.
 * - `toolchain`  — user-level toolchain bin discovery.
 * - `asset-cache` — public URL and connection-time DNS guards.
 * - `home-expansion` — `~`/`$HOME` shorthand expansion for env-supplied paths.
 * - `sandbox-env` — sandboxed agent-execution directory tree + env overlay.
 * - `resource-paths` — daemon CLI/resource-root/data-dir path resolution.
 * - `terminal` — in-memory interactive terminal (PTY) session manager.
 * - `shell`       — buffered command execution that re-enters the login
 *   shell so profile-only `PATH` entries are visible.
 *

 */

export { createCommandInvocation } from "./command.js";

export type { ResolveSystemProxyEnvOptions, SystemProxyCommandRunner } from "./proxy-env.js";
export {
  mergeProxyAwareEnv,
  parseMacosScutilProxyOutput,
  parseWindowsInternetSettingsProxyOutput,
  resolveSystemProxyEnv,
} from "./proxy-env.js";

/** Deprecated re-export: import these from `@jini-ai/core/contracts/site/platform-process`; removed at the next major. */
export type { ProcessUsage } from "@jini-ai/core/contracts/site/platform-process";
export type {
  ProcessUsagePorts,
  ProcessUsageOptions,
  ProcessStampContract,
  ProcessStampField,
  ProcessStampShape,
  SpawnProcessRequest,
  StampedProcessMatchCriteria,
} from "./process.js";
export {
  createProcessStampArgs,
  isProcessAlive,
  listProcessSnapshots,
  listProcessUsage,
  matchesProcessStamp,
  matchesStampedProcess,
  readFlagValue,
  readProcessStamp,
  readProcessStampFromCommand,
  spawnBackgroundProcess,
  spawnLoggedProcess,
  stopProcesses,
  waitForProcessExit,
} from "./process.js";

export type {
  AtomicCopyFileOptions,
  AtomicCopyFileResult,
  RemovePathBestEffortOptions,
  RemovePathBestEffortResult,
} from "./fs.js";
export { atomicCopyFile, pathContains, readLogTail, removePathBestEffort } from "./fs.js";

export type { HttpWaitOptions } from "./http.js";
export { waitForHttpOk } from "./http.js";

export type { DeadlineSignalOptions, FetchWithTimeoutOptions } from "./fetch-with-timeout.js";
export { FetchTimeoutError, ResponseLimitExceededError, createDeadlineSignal, fetchWithTimeout } from "./fetch-with-timeout.js";

export type { WellKnownUserToolchainOptions } from "./toolchain.js";
export { wellKnownUserToolchainBins } from "./toolchain.js";

export type { BufferedCommandResult } from "./shell.js";
export { execCommandViaLoginShell, execFileBuffered } from "./shell.js";

export {
  AssetCacheError,
  assertSafePublicUrl,
  createValidatingLookup,
} from "./asset-cache.js";

export { expandHomePrefix, resolveProjectRelativePath } from "./home-expansion.js";

export type { SandboxEnvConfig, SandboxRuntimeConfig, SandboxRuntimeRoots } from "./sandbox-env.js";
export {
  applySandboxRuntimeEnv,
  ensureSandboxRuntimeDirs,
  isSandboxImportedProjectRootAllowed,
  isSandboxModeEnabled,
  resolveSandboxRuntimeConfig,
  resolveSandboxRuntimeConfigFromEnv,
  sandboxAgentProfilesConfigPath,
  sandboxImportAllowedRoots,
  sandboxImportedProjectRootUnavailableReason,
} from "./sandbox-env.js";

export type {
  ResolveDaemonPluginPreviewsDirOptions,
  ResolveDaemonResourceRootOptions,
  ResolveDataDirOptions,
  ResourcePathsConfig,
} from "./resource-paths.js";
export {
  resolveDaemonCliPath,
  resolveDaemonPluginPreviewsDir,
  resolveDaemonResourceDir,
  resolveDaemonResourceRoot,
  resolveDataDir,
  resolveProcessResourcesPath,
} from "./resource-paths.js";

export { createTerminalService, ensureSpawnHelperExecutable, resolveShell, spawnHelperCandidatePaths, terminalSessionState } from "./terminal.js";

// Cohesive subpaths remain available as namespaced APIs without colliding with legacy names.
export * as filesystem from "./fs/index.js";
export * as guardedHttp from "./http/guarded/index.js";
export * as mail from "./mail/index.js";
export * as smtp from "./mail/smtp.js";
export * as secrets from "./secrets/index.js";
export * as credentialSets from "./secrets/credential-sets/index.js";

export { isPrivateAddress } from "./net/address.js";

export { defaultPlatformMessages } from "./messages.js";
export type { PlatformMessages } from "./messages.js";
