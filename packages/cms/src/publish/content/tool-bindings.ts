import type { ToolContributor } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { buildPublishContentRegistrations, type PublishContentToolDeps } from "./tool-registrations.js";
import { publishContentDerivedRisk } from "./tool-helpers.js";
import type { PublishContentDeps } from "./type-registry.js";

/** Bind a host's gateway and content ports without owning its composition root.
 * The optional projection is the HTTP importer's content-port projection, injected by server
 * composition so this feature needs no server import. Registrations remain lazy.
 * @complexity O(1); tool construction happens when the contributor is built.
 */
export function bindPublishContentTools<TDeps extends object>({ resolveDeps }: {
  resolveDeps(required: { routeDeps: TDeps }): PublishContentToolDeps;
}, _optional: Record<string, never> = {}) {
  function build({ routeDeps, surfaces }: { routeDeps: TDeps; surfaces: AssistantSurfaceDeps }, _options: Record<string, never> = {}) {
    return buildPublishContentRegistrations({ routeDeps: resolveDeps({ routeDeps }), surfaces });
  }

  function contribute<TContext extends TDeps = TDeps>({ buildPublishContentDeps }: {
    buildPublishContentDeps?: (deps: TContext) => PublishContentDeps<Record<string, unknown>>;
  } = {}, _options: Record<string, never> = {}): ToolContributor<TContext, AssistantSurfaceDeps> {
    return { domain: "publish-content", risk: publishContentDerivedRisk, build: (routeDeps, surfaces) => {
      const snapshot = { ...routeDeps };
      const makePublishContentDeps = buildPublishContentDeps && (() => buildPublishContentDeps(snapshot));
      // Host-bound publishing callbacks close over this bag too; give them the same HTTP projection
      // as pull hooks, rather than adding it only after the host has captured its dependencies.
      // Always snapshot the bag so captured callbacks ignore later host dependency replacements.
      const deps = resolveDeps({ routeDeps: { ...snapshot, ...(makePublishContentDeps ? { makePublishContentDeps } : {}) } });
      return buildPublishContentRegistrations({ surfaces, routeDeps: makePublishContentDeps ? { ...deps, makePublishContentDeps } : deps });
    } };
  }

  return { buildPublishContentRegistrations: build, contributePublishContentTools: contribute };
}
