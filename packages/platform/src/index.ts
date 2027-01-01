/** Common host primitives; other platform APIs live at their dedicated subpaths. */
export { createTerminalService, ensureSpawnHelperExecutable, resolveShell, spawnHelperCandidatePaths, terminalSessionState } from "./terminal.js";
export { FetchTimeoutError, ResponseLimitExceededError, createDeadlineSignal, fetchWithTimeout } from "./fetch-with-timeout.js";
export { assertSafePublicUrl, createAssetCacheDispatcher, createValidatingLookup, isCacheableExternalUrl } from "./asset-cache.js";
export { waitForHttpOk, waitForHttpText } from "./http.js";
export { createProcessStampArgs, isProcessAlive, listProcessSnapshots, readProcessCensus, listProcessUsage, matchesProcessStamp, matchesStampedProcess, readFlagValue, readProcessStamp, readProcessStampFromCommand, spawnBackgroundProcess, spawnLoggedProcess, spawnPipedProcess, stopProcesses, waitForProcessExit } from "./process.js";
export type { SigV4Credentials, SignSigV4Input, SignSigV4Result } from "./aws-sigv4.js";
export { signSigV4 } from './aws-sigv4.js';
export { windowsSystemTool } from './windows-system-tools.js';

export * from './download.js';
export * from './download-types.js';
export * from './blob-storage.js';
export { createAssetCache, assetCacheKey, assetCacheRewriteUrl, AssetCacheError } from './asset-cache.js';
export type { AssetCache, AssetCacheOptions, AssetCacheResult } from './asset-cache.js';
export * from './fs.js';
export * from './resource-paths.js';
export * from './sandbox-env.js';

export { inspectManagedDownload, pruneManagedDownloads, removeManagedDownload } from "./download-maintenance.js";
export { createManagedDownloadRegistry, defaultManagedDownloadRegistry } from './download-registry.js';
export type { ManagedDownloadRegistry } from './download-registry.js';

export { createCommandInvocation, createPackageManagerInvocation } from "./command.js";
export { mergeProxyAwareEnv, parseMacosScutilProxyOutput, parseWindowsInternetSettingsProxyOutput, resolveSystemProxyEnv } from "./proxy-env.js";
/** Deprecated re-export: import these from `@jini-ai/core/contracts/site/platform-process`; removed at the next major. */
export type { ProcessUsage } from "@jini-ai/core/contracts/site/platform-process";
export { execCommandViaLoginShell, execFileBuffered, execFileBufferedBytes } from "./shell.js";
export * as mail from "./mail/index.js";

export { createSmsDelivery, type SmsDeliveryDependencies, type SmsDeliveryResult, type SmsMessage, type SmsTransportResult } from './sms.js';
export { attachCliSession } from './cli-attach.js';
export { createSmsEngine, estimateSms, twilioSmsProvider, type SmsEngineHost, type SmsProvider } from './sms-engine.js';
export type { MessageHost, Delivery } from './message-delivery.js';
export { createGroupSender, type GroupMessage, type MessageChannel } from './group-message.js';
export { createMessageJourneys, type JourneyStep, type MessageJourney } from './message-journey.js';
