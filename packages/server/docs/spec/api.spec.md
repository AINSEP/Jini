Spec ID: SPEC-JINI-SERVER-API
Version: 2.0.0
Last Edited: 2026-10-03T04:10:53Z
Hash: sha256:6c3ad191439dc0f97a34aff25bf94d740229333e4c63afdc573f071887451e73
spec_mode: reverse_spec

# API contract: @jini-ai/server

## Entry points and calling convention

| Import suffix | Public surface |
|---|---|
| package root | Node listener preset, embedded kernel composition, base resources, features/profiles/activation, shutdown helpers, frontend-control compatibility export |

The desired consumer-adapter convention is `(required, optional = {})`. Current one-object/positional source signatures below remain callable; this specification does not invent overloads. Node/Express are required for the root. SQL drivers are supplied explicitly by the host, never autoloaded by this package.

## Listener and embedded composition

```ts
createLocalNodeDaemon(config: CreateLocalNodeDaemonConfig<Packs, BoundIds>): Promise<LocalNodeDaemon>;
composeJiniKernel(config: ComposeJiniKernelConfig): Promise<JiniKernel>;
createJiniKernelBase(options: CreateJiniKernelBaseOptions): Promise<JiniKernelBase>;
```

`createLocalNodeDaemon` requires `{dataDir, open: SqliteSyncOpener, packs}`. dataDir must already exist. Its overloads preserve the core pack missing-binding gate: supply a bindings callback if packs require tokens beyond `jini.eventLog`, `jini.runLifecycle`, `jini.agentExecutor`. Return is `{url, server: http.Server, activeFeatures: readonly string[], stop(): Promise<void>}`.

| Optional preset configuration | Consumer responsibility/default |
|---|---|
| port / host | 0 / 127.0.0.1 |
| env | process.env; preset mutates supplied map's `JINI_BIND_HOST` |
| profile / capabilities / features | local-daemon-v1; optional capability grant overrides and feature selection |
| apiToken | tokenEnvVar `JINI_API_TOKEN`, disableEnvVar `JINI_DISABLE_API_AUTH` |
| security | Default local gate; optional `{mode:'sidecar-strict', tokenEnvVar, exemptPaths?}`; host is inferred from listener config |
| bindings | Extend kernel token bindings to satisfy packs |
| onRunStarted / resolveRunInput | Explicit start callback takes precedence; otherwise input resolver drives AgentExecutor; absent both creates runs without a driver |
| agentDetector | Host detector or built-in runtime discovery |
| resolveWorkspaceRoot | Omitted resolver denies all resource-root lookup rather than guessing a path |
| httpExtensions | `(app: Express, {adapter, lifecycle, dataDir}) => void`, after API features and before caller packs/status |
| toolRegistrations | Host descriptor/handler/policy triples sharing kernel registry and executor |
| resolveDelegatedPrincipal | Host request-to-Principal resolver; absent resolution refuses the delegated call |
| discoveryFile | `<dataDir>/daemon.json`; false disables discovery |
| onShutdown | Host teardown callback before base handles close |

`composeJiniKernel` requires `{app: Express, adapter: AdapterContext, storage: JiniKernelStorage}`. storage is `{kind:'memory'}` or `{kind:'sqlite', dataDir, open}`. Optional profile defaults to agent-core-v1; security defaults to `{mode:'host'}`; installJsonBodyParser defaults true; `jsonBodyParserLimitBytes` is the byte limit of the JSON parser in front of the routes (102,400 when this function installs the parser; a caller with its own parser passes that parser's limit). It also accepts capabilities, features, featureOptions, extraFeatures, toolRegistrations, packs, bindings, agentExecutor overrides, env and `onAfterApiRoutes(app, callerDaemon, base)`.

It returns `{base, daemon, activation, disposeFeatures(), disposeCallerPacks(), closeBase(), close()}`. Every close/dispose method returns Promise<void>. It mounts an app but opens no listener; host owns its HTTP server. Caller pack HTTP routes require explicit mounting in onAfterApiRoutes; kernel composition creates their services and registers their tools, but does not automatically mount their HTTP routes.

`createJiniKernelBase` requires storage and accepts agentExecutor overrides in the same object. Return has eventLog, lifecycle, agentExecutor, registry, toolExecutor, sqlite (handle/path/dataDir or null), close. The base owns acquired resources; features only borrow them.

```ts
import express from 'express';
import { composeJiniKernel, createLocalNodeDaemon } from '@jini-ai/server';
const app = express();
const kernel = await composeJiniKernel({
  app, adapter: hostAdapter, storage: { kind: 'memory' },
  security: { mode: 'host' },
});
await kernel.close();
const daemon = await createLocalNodeDaemon({ dataDir, open: hostSqliteOpen, packs: [] });
await daemon.stop();
```

## Features, profiles and helpers

`JiniFeature = {id, provides: readonly CapabilityId[], requires?, phase?, compose(context): FeatureComposition}`. Context supplies kernel, routeHost and resolvedPortRef; composition returns `{pack, afterTools?}`. Phase defaults api and is probe/api/status. `FeatureBuildContext`, `FeatureComposition`, profile/phase/activation types and configuration/result types are exported by the root barrel.

| Current signature / constant | Return and ports |
|---|---|
| `defineJiniFeature(feature: JiniFeature)` | same feature |
| `isCapabilityId(required: { value: string })` | type guard for CapabilityId |
| `resolveFeatureActivation(input: FeatureActivationInput)` | FeatureActivationPlan; required features/profile, optional capabilities/featureOverrides; pure |
| `createBuiltInFeatures(options: BuiltInFeatureOptions = {})` | readonly JiniFeature[]; no resources acquired until feature composition |
| `buildDaemonDbOperations({db, file}: {db: SqliteDb; file: string}, _optional: Record<string, never> = {})` | DaemonDbOperations inspect/verify/vacuum; borrowed handle and real file |
| `projectDetectedAgent(agent: DetectedAgent)` | AgentSummary; maps models/reasoning/auth/diagnostic fields |
| `classifyRunFailureForRetry({code, signal, sideEffects?})` | boolean; daemon's process-exit retry classifier |
| `resolveBoundPort({address}: {address: {port:number} \| string \| null}, _optional: Record<string, never> = {})` | positive number or null |
| `resolveReportHost({bindHost}: {bindHost: string}, _optional: Record<string, never> = {})` | loopback for wildcard binds; brackets IPv6 literals |
| `normalizeDaemonBindHost({input}: {input: unknown}, _optional: Record<string, never> = {})` | trimmed String(input ?? '') or loopback fallback |
| `closeHttpServer(server: http.Server, options: CloseHttpServerOptions = {})` | Promise<void>; idleCloseMs 1000, closeTimeoutMs 5000 |
| `installGracefulShutdown(stop: () => Promise<void>, options: GracefulShutdownOptions = {})` | `{uninstall():void}`; SIGTERM/SIGINT, timeoutMs 10000, onExit defaults process.exit |
| `CAPABILITY_IDS`, `CORE_CAPABILITIES`, `JINI_PROFILES` | Frozen capability/profile vocabulary |
| `LOCAL_DAEMON_PRINCIPAL` | Principal identity `local-daemon`; no implicit permission grants |
| `DEFAULT_DAEMON_BIND_HOST` | `'127.0.0.1'` |

BuiltInFeatureOptions groups host seams for health, runs, agents, hostTools, terminal, daemonDb, delegatedToolCalls, modelProxy, research, daemonStatus, memory, media and frontendSessions. Required options for a selected feature are checked while composing it. The full current group shapes are in [builtin-features.ts](../../src/builtin-features.ts); no default host memory/routine/media engine is invented.

`createFrontendControl` is **not** exported from `@jini-ai/server`: it is owned by `@jini-ai/daemon/http`, and a host imports it from there (see `@jini-ai/daemon`'s API spec for its signature, resolver, defaults and the `FrontendControl` it returns). Wire its `routes({ host })` (a route list for `mountRoutes`), `toolRegistrations` and `bindOnStarted` to the host's routes, registry and start driver; `setTimer` is required (the preset exports `nodeSessionTimer`).

## Evidence and unavailable path

The package manifest exposes no `/lifecycle` path yet, despite source for staged boot/readiness. This specification covers the retained public paths; that proposed import remains unavailable. Evidence: current exported source, composition/kernel/activation/bootstrap tests; none were executed.

## Supplementary public contracts

These names are also reachable through the current export map. Parameter declarations below preserve source defaults, destructuring and collaborator types; linked declarations define result and DTO details. They do not add runtime validation beyond the behavior and error contracts. Types erase at runtime.

| Additional exported names | Kind and source |
|---|---|
| `ActivationReason`, `ActiveFeatureRecord`, `DeactivationReason`, `InactiveFeatureRecord` | type; [feature-activation.ts](../../src/feature-activation.ts) |
| `FeaturePhase`, `JiniProfile`, `JiniProfileId`, `ProfileActivation` | type; [feature.ts](../../src/feature.ts) |
| `GracefulShutdownHandle` | type; [host-bootstrap.ts](../../src/host-bootstrap.ts) |
| `JiniKernelSecurity` | type; [compose-jini-kernel.ts](../../src/compose-jini-kernel.ts) |
| `KernelBoundIds`, `LocalNodeHttpExtension`, `LocalNodeHttpExtensionContext` | type; [create-local-node-daemon.ts](../../src/create-local-node-daemon.ts) |
| `KernelSqliteAccess` | type; [kernel-base.ts](../../src/kernel-base.ts) |

## Current manifest boundary

The current `package.json` exposes `.`, `./adapters/node-pty`, `./owner-store`, `./shutdown`, `./shutdown/boot-work`, `./shutdown/idle-park`. Internal source exports do not create additional supported import paths. The contracts above describe source, not generated output.
