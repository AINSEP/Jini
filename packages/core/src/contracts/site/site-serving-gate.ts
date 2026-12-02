import type { SiteServeStatus } from './recovery-reconcile-interrupted-migration.js';

export async function siteServingDecision({ path, exactPaths, prefixes, readStatus }: {
  path: string; exactPaths: ReadonlySet<string>; prefixes: readonly string[]; readStatus: () => Promise<SiteServeStatus>;
}, _optional = {}): Promise<'serve' | 'blocked'> {
  if (exactPaths.has(path)) return 'serve';
  if (prefixes.some((prefix) => path.startsWith(prefix))) return 'serve';
  const status = await readStatus();
  return status !== 'BLOCKED_PENDING_RECOVERY' ? 'serve' : 'blocked';
}

export async function dispatchSiteServingGate(required: Parameters<typeof siteServingDecision>[0] & {
  serve: () => void; blocked: () => void; failure: (error: unknown) => void;
}, _optional = {}): Promise<void> {
  try {
    const decision = await siteServingDecision(required);
    if (decision === 'serve') {
      required.serve();
      return;
    }

    required.blocked();
  } catch (error) {
    required.failure(error);
  }
}

/** Recovery paths stay reachable while normal serving is blocked: aborting the listener would
 * remove the operator's recovery path. The host supplies that allowlist and the status reader. */
export function mountSiteServingGate<TRequest, TResponse>(required: {
  mount: (handler: (request: TRequest, response: TResponse, next: (error?: unknown) => void) => Promise<void>) => unknown;
  requestPath: (required: { request: TRequest }) => string;
  blocked: (required: { response: TResponse }) => void;
  exactPaths: ReadonlySet<string>; prefixes: readonly string[];
  readStatus: Parameters<typeof siteServingDecision>[0]['readStatus'];
}, _optional: Record<string, never> = {}): void {
  // Frameworks that do not observe async middleware rejections still need explicit forwarding.
  required.mount((request, response, next) => dispatchSiteServingGate({
    path: required.requestPath({ request }), exactPaths: required.exactPaths, prefixes: required.prefixes,
    readStatus: required.readStatus, serve: next, blocked: () => required.blocked({ response }), failure: next,
  }));
}
