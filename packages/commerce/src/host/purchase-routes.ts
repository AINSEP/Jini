import type { Express, IRouter, Request, Response } from "express";

import type { JsonRouteSpec } from "@jini-ai/core/contracts/server";

import { commerceCancelRoute, commerceReturnRoute, createOrderRoute, payOrderRoute, readOrderRoute } from "../http/purchase.js";
import { buyerPageRenderer } from "./buyer-page.js";
import type { CommerceRuntime } from "./types.js";
import type { CommerceFailures, CommerceStorefrontWeb } from "./web.js";

export interface PurchaseContext {
  web: Pick<CommerceStorefrontWeb, "mountJsonRoute" | "member" | "client" | "rateLimiter" | "renderBuyerPage">;
  workspaceId: string;
  runtime: CommerceRuntime;
  failures: (res: Response) => CommerceFailures;
}

/** One request's ports. A POST keeps origin, admission and the write on one merchant binding. */
function purchaseDeps({ web, workspaceId, runtime, failures }: PurchaseContext, req: Request, res: Response) {
  let commerce: ReturnType<CommerceRuntime["forRequest"]> = runtime;
  const bound = failures(res);
  return {
    workspaceId,
    failureReporter: bound.reporter,
    markNoStore: () => { res.set("Cache-Control", "no-store"); },
    resolveCommerce: () => {
      if (req.method === "POST") commerce = runtime.forRequest();
      return true;
    },
    checkLimit: () => web.rateLimiter.check({ key: web.client(req).ip }),
    setRetryAfter: ({ seconds }: { seconds: number }) => { res.set("Retry-After", String(seconds)); },
    buyer: () => web.member(req),
    sameOrigin: () => web.client(req).sameOrigin,
    checkoutOrigin: () => commerce.checkoutOrigin(),
    requestOrigin: () => req.get("origin") ?? `${web.client(req).protocol}://${req.get("host")}`,
    activate: () => commerce.activate({}),
    createOrder: (input: Parameters<CommerceRuntime["createOrder"]>[0]) => commerce.createOrder(input),
    pay: (input: Parameters<CommerceRuntime["pay"]>[0]) => commerce.pay(input),
    readOrder: (input: Parameters<CommerceRuntime["readOrder"]>[0]) => commerce.readOrder(input),
    renderBuyerPage: buyerPageRenderer({ web, failures: bound, req, res }),
  };
}

type ReporterDeps = Pick<ReturnType<typeof purchaseDeps>, "failureReporter">;

function mount<Input, Output, Deps>(
  { router, web, spec, depsFor }: {
    router: IRouter; web: Pick<CommerceStorefrontWeb, "mountJsonRoute">; spec: JsonRouteSpec<Input, Output, Deps>; depsFor: (req: Request, res: Response) => Deps & ReporterDeps;
  },
): void {
  const { method, path, parse, handle, successStatus } = spec;
  web.mountJsonRoute<Input, Output, Deps & ReporterDeps>({
    app: router as Express,
    spec: {
      method, path, parse,
      ...(successStatus === undefined ? {} : { successStatus }),
      handle: (args, ports) => handle(args, { ...ports, reporter: args.deps.failureReporter }),
    },
    depsForRequest: ({ req, res }) => depsFor(req, res),
  });
}

function mountBuyerPage(
  { router, route, context }: { router: IRouter; route: typeof commerceReturnRoute; context: PurchaseContext },
): void {
  router.get(route.path, (req, res, next) => {
    const deps = purchaseDeps(context, req, res);
    route.handle({ query: req.query, deps }, { reporter: deps.failureReporter })
      .then((reply) => { res.status(reply.status).set("Cache-Control", "no-store").type("html").send(reply.html); })
      .catch(next);
  });
}

export function registerPurchaseRoutes({ router, context }: { router: IRouter; context: PurchaseContext }): void {
  const { web } = context;
  const depsFor = (req: Request, res: Response) => purchaseDeps(context, req, res);
  mount({ router, web, spec: createOrderRoute, depsFor });
  mount({ router, web, spec: payOrderRoute, depsFor });
  mount({ router, web, spec: readOrderRoute, depsFor });
  mountBuyerPage({ router, route: commerceReturnRoute, context });
  mountBuyerPage({ router, route: commerceCancelRoute, context });
}
