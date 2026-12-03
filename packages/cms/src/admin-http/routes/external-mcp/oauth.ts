import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { runWithExternalMcpRateLimit, externalMcpErrorStatus } from "./route-helpers.js";
import type { ExternalMcpOAuthService } from '@jini-ai/core/contracts/site/api-connections-hosted-mcp';
import type { JsonRouteSpec } from '@jini-ai/core/contracts/server';
import type { ExternalMcpRoutePrincipal } from './shared.js';
import { externalMcpBrowserSignInRoute, externalMcpOAuthConnectRoute, externalMcpOAuthPollRoute, externalMcpSharedListRoute, externalMcpSharedLocalRoute, externalMcpSharedSelectRoute } from './oauth-specs.js';

export function registerExternalMcpOAuthConnectRoutes(required: {
  mountJson<Input, Output, Deps>(required: {
    spec: JsonRouteSpec<Input, Output, Deps, ExternalMcpRoutePrincipal>;
    authorization: "direct";
    before?: (facts: { rate: Parameters<typeof runWithExternalMcpRateLimit>[0]["deps"] }, next: () => Promise<void>) => Promise<void>;
    requestDeps: (facts: { callbackUrl: (required: { serverId: string }) => string; requireSharedSession: (required: { message: string; permission: string }) => void }) => Deps;
    failure: (facts: { error: unknown; json: (body: unknown, status: number) => void; incident: (error: unknown, options: { operation: string; code: string }) => void }) => void;
  }): void;
  mountRaw(required: {
    spec: typeof externalMcpBrowserSignInRoute & { path: string };
    authorization: "direct";
    before: (facts: { rate: Parameters<typeof runWithExternalMcpRateLimit>[0]["deps"]; noStore: (headers: Readonly<Record<string, string>>) => void; requireSession: (required: { message: string; permission: string }) => boolean }, next: () => Promise<void>) => Promise<void>;
    requestDeps: (facts: { callbackUrl: (required: { serverId: string }) => string }) => Parameters<typeof externalMcpBrowserSignInRoute.handle>[0]["deps"];
    failure: (facts: { error: unknown; json: (body: unknown, status: number) => void; incident: (error: unknown, options: { operation: string; code: string }) => void }) => void;
  }): void;
  service: ExternalMcpOAuthService;
  browserPath: string; sharedPermission: string; operation: string;
  reporter?: Pick<ErrorReporter, "record">;
  errors: Parameters<typeof externalMcpErrorStatus>[0]["deps"];
  makeBinding: Parameters<typeof externalMcpBrowserSignInRoute.handle>[0]["deps"]["makeBinding"];
  bindingCookie: Parameters<typeof externalMcpBrowserSignInRoute.handle>[0]["deps"]["bindingCookie"];
  invalidDestination: () => Error; invalidCredential: () => Error; localUnavailable: () => Error; sharedUnavailable: () => Error;
  copy: { browserSession: string; connectSession: string; sharedListSession: string; sharedLocalSession: string; sharedSelectSession: string; deviceSignInRefusal: Parameters<typeof externalMcpBrowserSignInRoute.handle>[0]["deps"]["deviceSignInRefusal"] };
}, _optional = {}): void {
  registerExternalMcpBrowserSignInRoute(required);
  registerSharedMcpRoutes(required);
  required.mountJson({ spec: externalMcpOAuthConnectRoute, authorization: "direct",
    before: (facts, next) => runWithExternalMcpRateLimit({ deps: facts.rate, run: next }),
    requestDeps: facts => ({
      beginConnect: input => required.service.beginConnect(input),
      callbackUrl: facts.callbackUrl,
      requireSharedSession: () => facts.requireSharedSession({ message: required.copy.connectSession, permission: required.sharedPermission }),
      invalidDestination: required.invalidDestination,
    }),
    failure: facts => sendExternalMcpOAuthError({ ...facts, required }),
  });
}

/** Authenticated, user-opened host hop: one cookie and redirect, never proof in a link.
 * @complexity O(1) plus the existing bounded connect/discovery work for one connection.
 */
function registerExternalMcpBrowserSignInRoute(required: Parameters<typeof registerExternalMcpOAuthConnectRoutes>[0], _optional = {}): void {
  required.mountRaw({ spec: createExternalMcpBrowserSignInRoute({ path: required.browserPath }), authorization: "direct",
    before: async (facts, next) => {
      facts.noStore({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
      await runWithExternalMcpRateLimit({ deps: facts.rate, run: async () => {
        if (!facts.requireSession({ message: required.copy.browserSession, permission: required.sharedPermission })) return;
        await next();
      } });
    },
    requestDeps: facts => ({
      beginConnect: input => required.service.beginConnect(input),
      makeBinding: required.makeBinding,
      callbackUrl: facts.callbackUrl,
      bindingCookie: required.bindingCookie,
      deviceSignInRefusal: required.copy.deviceSignInRefusal,
    }),
    failure: facts => sendExternalMcpOAuthError({ ...facts, required }),
  });
}

/** Saved selection is a session-only owner act; a site reference alone cannot grant itself access. */
function registerSharedMcpRoutes(required: Parameters<typeof registerExternalMcpOAuthConnectRoutes>[0], _optional = {}): void {
  required.mountJson({ spec: externalMcpSharedListRoute, authorization: "direct",
    requestDeps: facts => ({
      get listSharedConnections() { return required.service.listSharedConnections?.bind(required.service); },
      requireSharedSession: () => facts.requireSharedSession({ message: required.copy.sharedListSession, permission: required.sharedPermission }),
    }),
    failure: facts => sendExternalMcpOAuthError({ ...facts, required }),
  });
  required.mountJson({ spec: externalMcpSharedLocalRoute, authorization: "direct",
    before: (facts, next) => runWithExternalMcpRateLimit({ deps: facts.rate, run: next }),
    requestDeps: facts => ({
      get useLocalConnection() { return required.service.useLocalConnection?.bind(required.service); },
      requireSharedSession: () => facts.requireSharedSession({ message: required.copy.sharedLocalSession, permission: required.sharedPermission }),
      unavailable: required.localUnavailable,
    }),
    failure: facts => sendExternalMcpOAuthError({ ...facts, required }),
  });
  required.mountJson({ spec: externalMcpSharedSelectRoute, authorization: "direct",
    before: (facts, next) => runWithExternalMcpRateLimit({ deps: facts.rate, run: next }),
    requestDeps: facts => ({
      get useSharedConnection() { return required.service.useSharedConnection?.bind(required.service); },
      requireSharedSession: () => facts.requireSharedSession({ message: required.copy.sharedSelectSession, permission: required.sharedPermission }),
      invalidCredential: required.invalidCredential,
      unavailable: required.sharedUnavailable,
    }),
    failure: facts => sendExternalMcpOAuthError({ ...facts, required }),
  });
}

export function registerExternalMcpOAuthPollRoute(required: Pick<Parameters<typeof registerExternalMcpOAuthConnectRoutes>[0], "mountJson" | "service" | "errors" | "operation" | "reporter">, _optional = {}): void {
  required.mountJson({ spec: externalMcpOAuthPollRoute, authorization: "direct",
    before: (facts, next) => runWithExternalMcpRateLimit({ deps: facts.rate, run: next }),
    requestDeps: () => ({ pollDeviceAuthorization: input => required.service.pollDeviceAuthorization(input) }),
    failure: facts => sendExternalMcpOAuthError({ ...facts, required }),
  });
}

function sendExternalMcpOAuthError({ error, json, incident, required }: {
  error: unknown; json: (body: unknown, status: number) => void; incident: (error: unknown, options: { operation: string; code: string }) => void;
  required: Pick<Parameters<typeof registerExternalMcpOAuthConnectRoutes>[0], "errors" | "operation" | "reporter">;
}, _optional = {}): void {
  const reply = externalMcpErrorStatus({ error, deps: required.errors }, { reporter: required.reporter });
  if (reply) { json(reply.body, reply.status); return; }
  incident(error, { operation: required.operation, code: "INTERNAL_ERROR" });
}

export { externalMcpBrowserSignInRoute, externalMcpOAuthConnectRoute, externalMcpOAuthPollRoute, externalMcpSharedListRoute, externalMcpSharedLocalRoute, externalMcpSharedSelectRoute };

export function createExternalMcpBrowserSignInRoute({ path }: { path: string }, _optional = {}): typeof externalMcpBrowserSignInRoute & { path: string } {
  return { ...externalMcpBrowserSignInRoute, path };
}
