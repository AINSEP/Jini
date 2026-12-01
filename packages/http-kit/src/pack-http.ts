/**
 * Route-pack registrar: mounts every composed pack's `http` registrar (`Pack.http`, typed
 * `({ app: unknown, services }) => void` in `@jini-ai/core` so the kernel never depends on any one HTTP
 * framework) onto a concrete app instance. This is the piece of extraction-plan.md §3's
 * "@jini-ai/http-kit — HTTP/SSE transport + route-pack registrar" that ties a `Daemon` composed by
 * `createDaemon` to a real HTTP surface: a pack that declares an `http({ app, services })` function
 * gets called with the *same* app and the *same* services object `@jini-ai/cli` would receive via
 * `Pack.cli` (extraction-plan.md §2.3). `app` is typed `unknown` here (mirroring `Pack.http`'s own
 * signature) rather than a concrete Express app type, since this registrar itself never touches
 * `app` beyond passing it straight through to each pack's own `http({ app, services })`.
 *
 * Injecting an `ExecutionDelegate` for the tool-execution boundary (extraction-plan.md §2.5,
 * §10 task 6) is explicitly out of scope here — this registrar does not construct a `ToolExecutor`.
 * `mountPackHttp` only wires the transport-neutral pack composition already built in
 * `@jini-ai/core`; hosts supply their execution boundary independently of this registrar.
 *
 * **Note for pack authors:** a pack's own `http({ app, services })` registrar receives the concrete
 * Express instance the caller assembled — write it against Express's own API, or (preferred) build
 * it on `@jini-ai/http-kit`'s own `defineJsonRoute`/`mountJsonRoute`.
 */
import type { Daemon } from '@jini-ai/core';
import type { AnyPack } from '@jini-ai/core/composition';
/**
 * Calls `pack.http({ app, services })` for every pack in `packs` that declares an `http` registrar,
 * passing the services object `createDaemon` already composed for that pack. Packs with no
 * `http` registrar (e.g. a CLI-only or headless pack) are skipped.
 */
export function mountPackHttp<const Packs extends readonly AnyPack[]>({ app, packs, daemon }: { readonly app: unknown; readonly packs: Packs; readonly daemon: Daemon<Packs> }, _optional: Record<string, never> = {}
): void {
  const services = daemon.services as Record<string, unknown>;
  for (const pack of packs) {
    pack.http?.({ app, services: services[pack.name] });
  }
}
