/**
 * @module bootstrap
 *
 * Sidecar launch-env composition and runtime bootstrap. `createSidecarLaunchEnv`
 * builds the env a child sidecar is spawned with (base/ipc/namespace/source);
 * `bootstrapSidecarRuntime` validates the incoming stamp against the resolved
 * app/ipc/env, writes the canonical env back, and returns the live runtime
 * context. Depends on the path resolvers and the public types.
 */

import { resolveAppIpcPath, resolveSidecarBase } from "./paths.js";
import type {
  BootstrapSidecarRuntimeOptions,
  BootstrapSidecarRuntimeOptionsOptionalArgs,
  SidecarLaunchEnvRequestOptionalArgs,
  SidecarLaunchEnvRequest,
  SidecarRuntimeContext,
  SidecarStampShape,
} from "./types.js";

/** Read the host default when a Node adapter is called without an injected environment. */
export function readProcessEnvironment(env = process.env): NodeJS.ProcessEnv {
  return env;
}

/**
 * Compose the environment a child sidecar is launched with: the resolved base,
 * the stamp's ipc path, namespace, and source, layered over `extraEnv`.
 * @returns The launch environment.
 */
export function createSidecarLaunchEnv<TStamp extends SidecarStampShape>({
  base,
  contract,
  stamp,
}: SidecarLaunchEnvRequest<TStamp>, { extraEnv = readProcessEnvironment() }: SidecarLaunchEnvRequestOptionalArgs = {}): NodeJS.ProcessEnv {
  const normalizedStamp = contract.normalizeStamp({ input: stamp });
  return {
    ...extraEnv,
    [contract.env.base]: resolveSidecarBase({ contract, source: normalizedStamp.source }, { base, env: extraEnv }),
    [contract.env.ipcPath]: normalizedStamp.ipc,
    [contract.env.namespace]: normalizedStamp.namespace,
    [contract.env.source]: normalizedStamp.source,
  };
}

/**
 * @internal Assert that an existing env value, if present, matches the expected
 * canonical value.
 */
function assertMatchingEnv(env: NodeJS.ProcessEnv, key: string, expected: string): void {
  const current = env[key];
  if (current != null && current !== expected) {
    throw new Error(`sidecar env mismatch for ${key}: expected ${expected}, received ${current}`);
  }
}

/**
 * Bootstrap a sidecar runtime from an incoming stamp and env: validate app and
 * ipc path, confirm no conflicting env, write the canonical env back, and return
 * the resolved live runtime context.
 * @returns The resolved {@link SidecarRuntimeContext}.
 */
export function bootstrapSidecarRuntime<TStamp extends SidecarStampShape>(
  { stampInput, env, app, contract }: BootstrapSidecarRuntimeOptions<TStamp> & { stampInput: unknown; env: NodeJS.ProcessEnv },
  optionalArgs: BootstrapSidecarRuntimeOptionsOptionalArgs = {},
): SidecarRuntimeContext<TStamp> {
  const options = { app, contract, ...optionalArgs };
  const stamp = options.contract.normalizeStamp({ input: stampInput });
  const expectedApp = options.contract.normalizeApp({ app: options.app });
  if (stamp.app !== expectedApp) {
    throw new Error(`sidecar stamp app mismatch: expected ${expectedApp}, received ${stamp.app}`);
  }

  const base = resolveSidecarBase({ contract: options.contract, source: stamp.source }, { base: options.base ?? null, env, ...(options.projectRoot === undefined ? {} : { projectRoot: options.projectRoot }) });
  const ipc = resolveAppIpcPath({ app: stamp.app, contract: options.contract, namespace: stamp.namespace }, { env });
  if (stamp.ipc !== ipc) {
    throw new Error(`sidecar ipc path mismatch: expected ${ipc}, received ${stamp.ipc}`);
  }

  assertMatchingEnv(env, options.contract.env.ipcPath, stamp.ipc);
  assertMatchingEnv(env, options.contract.env.namespace, stamp.namespace);
  assertMatchingEnv(env, options.contract.env.source, stamp.source);

  env[options.contract.env.ipcPath] = ipc;
  env[options.contract.env.namespace] = stamp.namespace;
  env[options.contract.env.source] = stamp.source;

  return {
    app: stamp.app,
    base,
    ipc,
    mode: stamp.mode,
    namespace: stamp.namespace,
    source: stamp.source,
  };
}
