import type { NextFunction, Request, RequestHandler, Response } from 'express';

/** An async Express route or middleware body. Its returned value is ignored, as Express ignores it. */
export type AsyncRouteHandler = (req: Request, res: Response, next: NextFunction) => Promise<unknown>;

/** What `asyncRoute` returns: the Express handler, plus the original async handler under `handler`. */
export type AsyncRouteRequestHandler = RequestHandler & { readonly handler: AsyncRouteHandler };

/**
 * Makes a rejected async route or middleware reach the app's error middleware instead of leaving
 * the request open. Express 4 drops the promise an async handler returns, so a failed await
 * before (or outside) the handler's own `try` would hang the browser until it timed out. This
 * forwards the rejection to `next(error)`, which is what Express 5 does natively.
 *
 * The original handler stays reachable as `.handler` so tests that pull a route out of Express's
 * router stack and call it directly can still await the real work; the wrapper itself returns
 * before the handler finishes.
 * @complexity O(1) per request on top of the wrapped handler.
 * @example app.get(path, asyncRoute({ handler: async (req, res) => { res.json(await load(req)); } }));
 */
export function asyncRoute({ handler }: { handler: AsyncRouteHandler }, _optional: Record<string, never> = {}): AsyncRouteRequestHandler {
  const forwardRejection: RequestHandler = (req, res, next) => {
    handler(req, res, next).catch((error: unknown) => { next(asRouteFailure(error)); });
  };
  return Object.assign(forwardRejection, { handler });
}

/**
 * Turns a rejection into something `next` treats as a failure. Express reads a falsy argument as
 * "carry on" and the strings "route"/"router" as routing instructions, so a handler that rejects
 * with one of those would silently fall through to the next route instead of failing.
 */
function asRouteFailure(error: unknown): unknown {
  if (error === undefined || error === null) return new Error('The request handler stopped without saying why.');
  if (!error || error === 'route' || error === 'router') return new Error(`The request handler rejected with ${JSON.stringify(error)} instead of an error.`);
  return error;
}
