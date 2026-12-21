import { createPersonalCliToolsRegistrations } from '@jini-ai/daemon/chat-settings';
/**
 * @module compose-jini-kernel
 *
 * The one composition path. Everything this package can mount goes through here — including
 * `createLocalNodeDaemon`, which is now a listener/discovery wrapper over this function rather than
 * a second, independently-drifting assembly.
 *
 * That single-path property is the point. When a preset assembles routes and tools inline *and* a
 * separate "composable" surface exists beside it, the two disagree the moment someone adds a family
 * to one and forgets the other — and the disagreement is invisible, because both compile. Here a
 * new family is a `JiniFeature` in the catalog, and every consumer picks it up or explicitly does
 * not; there is no second place to forget.
 *
 * Mounting order is fixed and load-bearing:
 *
 * 1. `probe`-phase routes — before the body parser and before any auth, so liveness/readiness never
 *    depends on either.
 * 2. `sidecar-strict`'s bearer gate, when that mode is active — ahead of the body parser, so a
 *    request this gate will reject never has its body parsed at all. It needs only `req.path` and the
 *    `Authorization` header.
 * 3. the JSON body parser, then (when this composition owns security) the remaining gates:
 *    `sidecar-strict`'s origin guard, or `jini-local`'s bearer + origin pair.
 * 4. `api`-phase routes, in catalog order.
 * 5. the caller's own `onAfterApiRoutes` hook — product HTTP extensions and pack routes.
 * 6. `status`-phase routes, last, so a status surface reports on a fully assembled app.
 *
 * Tools are registered for every active feature **before any route mounts**, so a feature's routes
 * can assume its own tools exist, and `afterTools` hooks (the tool catalog's durable snapshot) see
 * the complete registry rather than a partial one.
 */
import { lockMailbox } from './live-chat-policy.js';
import express, { type Express } from 'express';

import {
  bindings,
  assertValidAllowedOrigins,
  configuredAllowedOrigins,
  createDaemon,
  disposePacks,
  registerPackTools,
  type Bindings,
  type Daemon,
  type ToolRegistration,
} from '@jini-ai/core';
import type { AnyPack } from '@jini-ai/core/composition';
import { AgentExecutorToken, EventLogToken, RunLifecycleToken } from '@jini-ai/daemon';
import {
  mountPackHttp,
  registerApiBearerAuthMiddleware,
  registerApiOriginGuardMiddleware,
  requireStrictBearerToken,
} from '@jini-ai/http-kit';
import { type RouteHostContext } from '@jini-ai/core/contracts/server';
import type { DaemonRouteHost } from '@jini-ai/daemon/http';

import { createBuiltInFeatures, type BuiltInFeatureOptions } from './builtin-features.js';
import {
  JINI_PROFILES,
  type CapabilityId,
  type FeatureBuildContext,
  type FeaturePhase,
  type JiniFeature,
  type JiniProfileId,
} from './feature.js';
import { resolveFeatureActivation, type FeatureActivationPlan } from './feature-activation.js';
import { createJiniKernelBase, type JiniKernelBase, type JiniKernelStorage } from './kernel-base.js';
import { PRESET_JSON_PARSER_LIMIT_BYTES, presetRouteHost } from './route-host.js';

/** Replaceable server validation wording shared by every composition entry. */
export const defaultServerMessages = { invalidSecurityMode: 'an explicit supported security mode is required' };

/** The token ids every composition binds before any caller customization runs. */
export type KernelBoundIds = 'jini.eventLog' | 'jini.runLifecycle' | 'jini.agentExecutor';

/** How this composition's `/api` surface is guarded. */
export type JiniKernelSecurity =
  /** The caller's app already owns authentication/origin policy. Nothing is installed. */
  | {
      readonly mode: 'host';
      /** Enable OS-account peer mail only for a single principal. */
      readonly singlePrincipal?: boolean;
    }
  /** This composition installs the loopback-daemon bearer gate and origin guard. */
  | {
      readonly mode: 'jini-local';
      readonly host: string;
      readonly apiToken?: { readonly tokenEnvVar?: string; readonly disableEnvVar?: string };
    }
  /**
   * Like `jini-local`, but for a daemon whose threat model is **another process running as the same
   * OS user**, not a remote attacker: every `/api` request must carry the bearer token, including
   * one arriving from `127.0.0.1`, and an unconfigured token fails closed with 503 rather than
   * silently serving unauthenticated callers.
   *
   * Use this when the daemon holds authority a co-resident process should not be able to borrow —
   * starting real agent runs, executing tools against a real database. A loopback bind keeps remote
   * hosts out but does nothing about a sibling process, which is precisely what `jini-local`'s
   * loopback short-circuit trusts.
   *
   * `probe`-phase routes (health/readiness/version) mount before this gate and therefore stay
   * reachable without a token — monitoring never needs a secret.
   */
  | {
      readonly mode: 'sidecar-strict';
      readonly host: string;
      /**
       * Env var carrying the required bearer token. Required with no default — this package does
       * not name a host's secret, matching every other host-resolved seam in the engine.
       */
      readonly tokenEnvVar: string;
      /**
       * Exact `req.path` values this gate does not apply to. Defaults to none. Every entry is a hole
       * in the gate, so each one belongs at the mount site with a stated reason — the intended use
       * is a callback route whose only legitimate caller cannot yet present a credential.
       */
      readonly exemptPaths?: readonly string[];
    };

export interface ComposeJiniKernelConfig {
  /** The app to mount onto. Always caller-supplied — this function never opens a listener. */
  readonly app: Express;
  readonly adapter: RouteHostContext;
  /** The port the listener bound; the host updates `current` after binding, and features and the origin middleware read it per call. */
  readonly resolvedPortRef: { readonly current: number };
  readonly storage: JiniKernelStorage;
  readonly aiTrace?: Parameters<typeof createJiniKernelBase>[0]['aiTrace'];
  readonly lifecycle?: Parameters<typeof createJiniKernelBase>[0]['lifecycle'];
  /** @default 'agent-core-v1' — the conservative embedding posture. */
  readonly profile?: JiniProfileId;
  /** Raises or lowers the profile's capability ceiling. A denial here always wins. */
  readonly capabilities?: Readonly<Partial<Record<CapabilityId, boolean | undefined>>>;
  /** Names built-in (or `extraFeatures`) features on/off within that ceiling. */
  readonly features?: Readonly<Record<string, boolean | undefined>>;
  readonly featureOptions?: BuiltInFeatureOptions;
  /** Product features. Same shape, same activation rules, same atomicity — no second path. */
  readonly extraFeatures?: readonly JiniFeature[];
  /** Host-contributed tools, registered after every active feature's own. */
  readonly toolRegistrations?: readonly ToolRegistration[];
  /** Caller-owned `@jini-ai/core` packs, composed against the kernel bindings. */
  readonly packs?: readonly AnyPack[];
  readonly bindings?: (b: Bindings<KernelBoundIds>) => Bindings<string>;
  readonly agentExecutor?: Parameters<typeof createJiniKernelBase>[0]['agentExecutor'];
  /** Host-bound process control, file lock and atomic writer, handed to the kernel base unchanged. */
  readonly osPorts: Parameters<typeof createJiniKernelBase>[0]['osPorts'];
  /** Explicit trust policy; omitted and unknown modes are rejected before opening resources. */
  readonly security: JiniKernelSecurity;
  /** @default true — set false when the caller's app already parses JSON bodies. */
  readonly installJsonBodyParser?: boolean;
  /**
   * The byte limit of the JSON parser in front of the routes. Leave it out when this function
   * installs the parser (102,400, the parser's own default). A caller that set
   * `installJsonBodyParser: false` passes the limit of its own parser: route groups size their
   * own body limit from this number so that they never refuse a body the parser accepted.
   */
  readonly jsonBodyParserLimitBytes?: number;
  /**
   * Runs after `api`-phase routes and before `status`-phase ones.
   *
   * Receives `base` explicitly rather than letting the caller close over the `JiniKernel` this
   * function returns: the hook fires *during* composition, so that binding does not exist yet and
   * reading it would be a temporal-dead-zone `ReferenceError` at boot.
   */
  readonly onAfterApiRoutes?: (app: Express, daemon: Daemon<readonly AnyPack[]>, base: JiniKernelBase) => void;
  /** @default process.env */
  readonly env?: NodeJS.ProcessEnv;
}

export interface JiniKernel {
  readonly base: JiniKernelBase;
  /** The composed caller packs' services, exactly as `createDaemon` returns them. */
  readonly daemon: Daemon<readonly AnyPack[]>;
  /** What was mounted, why, and what it grants — the machine-readable answer to "is X on?". */
  readonly activation: FeatureActivationPlan;
  /**
   * Runs every active feature pack's `dispose`, in reverse composition order, best-effort. Separate
   * from {@link closeBase} so a composition root can interleave its own shutdown steps between the
   * two — which is exactly what the standalone daemon does.
   */
  disposeFeatures(): Promise<void>;
  /**
   * Runs every **caller** pack's `dispose`, in reverse composition order, best-effort. Idempotent.
   *
   * This composition called `createDaemon` on `config.packs`, so it — not the caller — is what
   * built their services; a pack whose `services()` opened a socket, a timer or a database handle
   * has no other owner to release it. Kept separate from {@link disposeFeatures} for the same
   * reason that one is separate from {@link closeBase}: a composition root shuts down in its own
   * order, and the standalone daemon interleaves discovery-record removal and the host's
   * `onShutdown` hook between these steps.
   */
  disposeCallerPacks(): Promise<void>;
  /** Closes the kernel-owned sqlite handles. Idempotent. */
  closeBase(): Promise<void>;
  /** {@link disposeFeatures}, then {@link disposeCallerPacks}, then {@link closeBase}. */
  close(): Promise<void>;
}

function mountPhase(
  phase: FeaturePhase,
  app: Express,
  composed: readonly ComposedFeature[],
  daemon: Daemon<readonly AnyPack[]>,
): void {
  for (const entry of composed) {
    if ((entry.feature.phase ?? 'api') !== phase) continue;
    mountPackHttp({ app, packs: [entry.pack], daemon });
  }
}

interface ComposedFeature {
  readonly feature: JiniFeature;
  readonly pack: AnyPack;
  readonly afterTools?: () => void;
}

const originConfig = { allowedOriginsEnvVar: 'JINI_ALLOWED_ORIGINS', webPortEnvVar: 'JINI_WEB_PORT', bindHostEnvVar: 'JINI_BIND_HOST' };

function prepareComposition(
  { config }: { config: ComposeJiniKernelConfig },
  _optional: Record<string, never> = {},
) {
  const security = config.security;
  if (!security || !['host', 'jini-local', 'sidecar-strict'].includes(security.mode)) {
    throw new Error(defaultServerMessages.invalidSecurityMode);
  }
  const env = config.env ?? process.env;

  // Boot-time, unconditional — deliberately not scoped to `security.mode === 'sidecar-strict' |
  // 'jini-local'` the way `mountApiSecurity`'s `configuredAllowedOrigins({ config, env })` call is. It computes
  // `extraAllowedOrigins` once at composition time too, but only for the two modes that mount
  // `registerApiOriginGuardMiddleware`; the explicit `'host'` mode never reaches that call, so a
  // malformed `JINI_ALLOWED_ORIGINS` would otherwise go undetected at boot regardless of mode and
  // only surface later, inside `isLocalSameOrigin` (via `guardSameOrigin`, which every
  // `mountJsonRoute` route and the attachment/model-proxy routes call), on whichever request
  // happened to be first to need a same-origin decision. Asserting here — before any resource
  // opens, matching the "fails before a single resource is opened" convention just below — turns
  // that into a fail-fast boot error instead. `configuredAllowedOrigins` itself no longer throws
  // (see its own doc): this is the ONE place that still does, deliberately.
  assertValidAllowedOrigins({ config: originConfig, env });

  const profile = JINI_PROFILES[config.profile ?? 'agent-core-v1'];
  const catalog: readonly JiniFeature[] = [
    ...createBuiltInFeatures(config.featureOptions ?? {}),
    ...(config.extraFeatures ?? []),
  ];

  // Pure, and first: an invalid selection fails before a single resource is opened.
  const activation = resolveFeatureActivation({
    features: catalog,
    profile,
    ...(config.capabilities === undefined ? {} : { capabilities: config.capabilities }),
    ...(config.features === undefined ? {} : { featureOverrides: config.features }),
  });

  return { security, env, catalog, activation };
}

function composeFeatures(
  { base, adapter, routeHost, resolvedPortRef, catalog, activation, composed, env }: {
    base: JiniKernelBase;
    adapter: RouteHostContext;
    env: Readonly<Record<string, string | undefined>>;
    routeHost: DaemonRouteHost;
    resolvedPortRef: { readonly current: number };
    catalog: readonly JiniFeature[];
    activation: FeatureActivationPlan;
    composed: ComposedFeature[];
  },
  _optional: Record<string, never> = {},
): void {
  const featureContext: FeatureBuildContext = { kernel: base, adapter, routeHost, resolvedPortRef, env };
  const byId = new Map(catalog.map((feature) => [feature.id, feature]));
  for (const record of activation.active) {
    const feature = byId.get(record.id)!;
    const composition = feature.compose(featureContext);
    composed.push({
      feature,
      pack: composition.pack,
      ...(composition.afterTools === undefined ? {} : { afterTools: composition.afterTools }),
    });
  }
}

function compositionRegistrations({ config, base, security }: {
  config: ComposeJiniKernelConfig; base: JiniKernelBase; security: JiniKernelSecurity;
}) {
  const registrations = config.toolRegistrations ?? [];
  // Embedded hosts own their tool surface. The authenticated standalone daemon owns the app setting.
  if (security.mode === 'host' || !base.sqlite || !base.personalCliTools) return registrations;
  return [...createPersonalCliToolsRegistrations(base.personalCliTools), ...registrations];
}

function registerCompositionTools(
  { base, featurePacks, featureDaemon, callerPacks, callerDaemon, registrations, composed }: {
    base: JiniKernelBase;
    featurePacks: readonly AnyPack[];
    featureDaemon: Daemon<readonly AnyPack[]>;
    callerPacks: readonly AnyPack[];
    callerDaemon: Daemon<readonly AnyPack[]>;
    registrations: readonly ToolRegistration[];
    composed: readonly ComposedFeature[];
  },
  _optional: Record<string, never> = {},
): void {
  // Every tool, from every source, before any route mounts.
  registerPackTools({ registry: base.registry, packs: featurePacks, daemon: featureDaemon });
  // Host-contributed tools after the features' own, so a collision names the host's id rather
  // than silently shadowing a built-in.
  for (const registration of registrations) base.registry.register(registration);
  registerPackTools({ registry: base.registry, packs: callerPacks, daemon: callerDaemon });

  // Only now is the registry complete — see `toolCatalog`'s own `afterTools` doc.
  for (const entry of composed) entry.afterTools?.();
}

function mountSecurity(
  { config, security, env }: { config: ComposeJiniKernelConfig; security: JiniKernelSecurity; env: NodeJS.ProcessEnv },
  _optional: Record<string, never> = {},
): void {
  const { app } = config;
  // `sidecar-strict`'s bearer gate mounts BEFORE the body parser, unlike `jini-local`'s: a caller
  // this gate is going to reject with 401 should never have had its body parsed in the first place.
  // The gate reads only `req.path` and the `Authorization` header, so it needs nothing the parser
  // provides. Its origin guard still mounts below, alongside `jini-local`'s.
  if (security.mode === 'sidecar-strict') {
    app.use(
      requireStrictBearerToken({
        tokenEnvVar: security.tokenEnvVar,
        env,
      }, security.exemptPaths !== undefined ? { exemptPaths: security.exemptPaths } : {}),
    );
  }

  if (config.installJsonBodyParser !== false) app.use(express.json());

  mountApiSecurity({ config, security, env });
}

function mountApiSecurity(
  { config, security, env }: { config: ComposeJiniKernelConfig; security: JiniKernelSecurity; env: NodeJS.ProcessEnv },
  _optional: Record<string, never> = {},
): void {
  const { app } = config;
  if (security.mode === 'jini-local') {
    registerApiBearerAuthMiddleware({ app,
      tokenConfig: {
        tokenEnvVar: security.apiToken?.tokenEnvVar ?? 'JINI_API_TOKEN',
        disableEnvVar: security.apiToken?.disableEnvVar ?? 'JINI_DISABLE_API_AUTH',
      },
      env,
    });
  }

  if (security.mode === 'sidecar-strict' || security.mode === 'jini-local') {
    registerApiOriginGuardMiddleware({ app, deps: {
      host: security.host,
      extraAllowedOrigins: configuredAllowedOrigins({ config: originConfig, env }),
      getResolvedPort: () => config.resolvedPortRef.current,
      env,
      ...originConfig,
    } });
  }
}

/** Run `run` at most once; every later call returns the first call's promise. */
function onceAsync(run: () => Promise<unknown>): () => Promise<void> {
  let started: Promise<void> | null = null;
  return () => {
    started ??= run().then(() => undefined);
    return started;
  };
}

/** The kernel's own services, bound first so a caller's `bindings` hook can extend or replace them. */
function bindKernelServices({ config, base }: { config: ComposeJiniKernelConfig; base: JiniKernelBase }) {
  const kernelBindings = bindings({})
    .bind({ token: EventLogToken, impl: base.eventLog })
    .bind({ token: RunLifecycleToken, impl: base.lifecycle })
    .bind({ token: AgentExecutorToken, impl: base.agentExecutor });
  return config.bindings ? config.bindings(kernelBindings) : kernelBindings;
}

/** Mount in the fixed order: probe, security, api (then the caller's hook), status. */
function mountAppPhases(
  { config, base, security, env, composed, featureDaemon, callerDaemon }: {
    config: ComposeJiniKernelConfig; base: JiniKernelBase; security: ReturnType<typeof prepareComposition>["security"];
    env: ReturnType<typeof prepareComposition>["env"]; composed: ComposedFeature[];
    featureDaemon: Daemon<readonly AnyPack[]>; callerDaemon: Daemon<readonly AnyPack[]>;
  },
): void {
  const { app } = config;
  mountPhase('probe', app, composed, featureDaemon);

  mountSecurity({ config, security, env });

  mountPhase('api', app, composed, featureDaemon);
  config.onAfterApiRoutes?.(app, callerDaemon, base);
  mountPhase('status', app, composed, featureDaemon);
}

function lifecycleOptions({ aiTrace, lifecycle }: ComposeJiniKernelConfig) {
  return { ...(aiTrace && { aiTrace }), ...(lifecycle && { lifecycle }) };
}

/**
 * Composes the kernel, the selected feature set, and the caller's own packs onto `config.app`.
 *
 * @throws For any activation error (unknown feature id, denied capability under an explicit enable,
 * unmet `requires`), any missing required feature option, a duplicate tool id, or a failed
 * rehydration. Every kernel resource opened before the failure is disposed and closed before the
 * error propagates, so a failed composition never leaks a sqlite file handle or a pty manager.
 */
export async function composeJiniKernel(config: ComposeJiniKernelConfig): Promise<JiniKernel> {
  const { security, env, catalog, activation } = prepareComposition({ config });

  const base = await createJiniKernelBase({
    storage: config.storage,
    ...lifecycleOptions(config),
    ...(config.adapter.errors ? { errors: config.adapter.errors } : {}),
    osPorts: config.osPorts,
    agentExecutor: { ...config.agentExecutor, hostEnv: config.agentExecutor?.hostEnv ?? env,
      ...lockMailbox({ security, liveChats: config.agentExecutor?.liveChats }) },
  });

  const composed: ComposedFeature[] = [];
  let featureDaemon: Daemon<readonly AnyPack[]> = { services: {} };
  let callerDaemon: Daemon<readonly AnyPack[]> = { services: {} };
  const callerPacks = config.packs ?? [];

  try {
    const boundBindings = bindKernelServices({ config, base });

    callerDaemon = createDaemon({ packs: callerPacks, bindings: boundBindings });

    const routeHost = presetRouteHost({ context: config.adapter, parserLimitBytes: config.jsonBodyParserLimitBytes ?? PRESET_JSON_PARSER_LIMIT_BYTES });
    composeFeatures({ base, adapter: config.adapter, routeHost, resolvedPortRef: config.resolvedPortRef, catalog, activation, composed, env });

    const featurePacks = composed.map((entry) => entry.pack);
    featureDaemon = createDaemon({ packs: featurePacks, bindings: bindings({}) });

    registerCompositionTools({ base, featurePacks, featureDaemon, callerPacks, callerDaemon,
      registrations: compositionRegistrations({ config, base, security }), composed });

    mountAppPhases({ config, base, security, env, composed, featureDaemon, callerDaemon });
  } catch (error) {
    // Reverse of the order they were built: features composed against an already-constructed caller
    // daemon, so they release first. The caller's packs are disposed here too — `createDaemon` ran
    // their `services()` before the first feature composed, so a failure anywhere after that point
    // leaves whatever those services opened with no owner at all.
    await disposePacks({
      packs: composed.map((entry) => entry.pack),
      daemon: featureDaemon,
    });
    await disposePacks({ packs: callerPacks, daemon: callerDaemon });
    await base.close();
    throw error;
  }

  return composedKernelHandle({ base, activation, composed, featureDaemon, callerPacks, callerDaemon });
}

/** Bind idempotent teardown after every feature and caller pack has mounted successfully. */
function composedKernelHandle({ base, activation, composed, featureDaemon, callerPacks, callerDaemon }: {
  base: JiniKernelBase; activation: FeatureActivationPlan; composed: readonly ComposedFeature[];
  featureDaemon: Daemon<readonly AnyPack[]>; callerPacks: readonly AnyPack[]; callerDaemon: Daemon<readonly AnyPack[]>;
}): JiniKernel {
  const disposeFeatures = onceAsync(() => disposePacks({ packs: composed.map((entry) => entry.pack), daemon: featureDaemon }));
  const disposeCallerPacks = onceAsync(() => disposePacks({ packs: callerPacks, daemon: callerDaemon }));

  return {
    base,
    daemon: callerDaemon,
    activation,
    disposeFeatures,
    disposeCallerPacks,
    closeBase: () => base.close(),
    async close(): Promise<void> {
      await disposeFeatures();
      await disposeCallerPacks();
      await base.close();
    },
  };
}
