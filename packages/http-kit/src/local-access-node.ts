import type { RequestListener } from 'node:http';
import { createLocalAccessMiddleware, createLocalAccessUpgradeGuard, type LocalAccessOptions, type LocalUpgradeHandler } from './local-access-adapters.js';

/** Supply these as the raw Node server's request listener and sole upgrade listener. */
export function createNodeLocalAccess({ request, upgrade, ...options }: LocalAccessOptions & {
  request: RequestListener;
  upgrade: LocalUpgradeHandler;
}): { request: RequestListener; upgrade: LocalUpgradeHandler } {
  const admit = createLocalAccessMiddleware(options);
  return {
    request: (req, res) => admit(req, res, () => request(req, res)),
    upgrade: createLocalAccessUpgradeGuard({ ...options, accept: upgrade }),
  };
}
