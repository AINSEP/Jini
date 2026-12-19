import { buildDomainRegistrations, defineTool, indexCatalogById, ToolInputError, type AgentToolDefinition, type AgentToolSideEffect, type ToolContributor, type ToolRegistration } from "@jini-ai/core";
import type { Clock } from "@jini-ai/core/primitives";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/core/tool-permissions";
import { disconnectAndForgetDestination, type GrantReverseResult } from "./connect-destination.js";
import type { PublishContentPeerRepoPort } from "./peer-registry.js";
import { toolMetadata } from "./tool-metadata.js";

/** Only the ports the admin disconnect handler uses; no HTTP handshake or secret decryption. */
export interface PublishContentDisconnectDeps {
  readonly workspaceId: string;
  readonly authorize: Parameters<typeof requireToolPermission>[0]["authorize"];
  readonly clock: Clock;
  readonly idGen: { newId(): string };
  readonly publishContentPeerRepo: PublishContentPeerRepoPort;
  /** Test seam. Absent in production, where the repo's own deploy config is read. */
  readonly findPublishCandidate?: () => Promise<string | null>;
}

/**
 * The host values the disconnect tool needs and the package must not import. Every field is
 * REQUIRED. `D` is the host's deps bag, handed through untouched.
 */
export interface PublishContentDisconnectHost<D extends PublishContentDisconnectDeps> {
  /** The catalog-module path recorded in the tool's registration metadata. */
  readonly catalogModule: string;
  /** Reverses the local grant; called only by the compensated disconnect. */
  reverseGrant(required: { deps: D }, optional?: Record<string, never>): Promise<GrantReverseResult>;
  /** The refusal for a local-settings write failure: the host's error class test and its copy. */
  readonly settingsWriteFailure: { isInstance(required: { error: unknown }, optional?: Record<string, never>): boolean; readonly message: string };
}

export const catalog: readonly AgentToolDefinition[] = [defineTool({
  name: "publish_content_disconnect",
  purpose: "Disconnect this computer from its current public publishing destination.",
  description: [
    "Disconnect this computer from its current public publishing destination.",
    "Use when: The user wants this computer to stop publishing to the connected site.",
    "Don't use when: You want to repair or establish the connection. Use publish_content_connect.",
    "Arguments: No arguments are required. The tool targets this computer’s current connection.",
    "Returns: The disconnected state and the nextStep for deploying the grant change.",
    "Side effects: Forgets the current destination and reverses the local publishing grant. Saved credentials and public content remain in place.",
    "Fails when: The grant or local settings cannot be changed, or access is denied.",
  ].join("\n"),
  inputExample: {},
  sideEffects: "mutates-durable-state",
  authorization: { permission: "publish_content.apply" },
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
})];
export const derivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map([
  // disconnectAndForgetDestination -> peer delete/compensating restore + the host's grant reversal (config write).
  ["publish_content_disconnect", "mutates-durable-state"],
]);

/**
 * Builds the `publish_content_disconnect` registration and contributor bound to a host's grant
 * reversal and refusal copy.
 * @returns `buildRegistrations` (one reversible mutation; disconnected calls remain successful) and
 * `contributePublishContentDisconnectTools` (a distinct domain so status/connect tools remain registered).
 * @complexity O(1) wiring; the handler is O(n) in saved peers plus one config write.
 */
export function createPublishContentDisconnectTools<D extends PublishContentDisconnectDeps>({ host }: { host: PublishContentDisconnectHost<D> }, _optional = {}) {
  /**
   * Wires the same compensated disconnect used by the admin destination route.
   * @param deps - Workspace, authorization, connected-peer and local grant ports.
   * @returns One reversible mutation; disconnected calls remain successful.
   * @throws ToolInputError when local settings cannot be saved; unexpected port faults propagate.
   * @complexity O(1) wiring; handler O(n) in saved peers plus one config write.
   */
  function buildRegistrations(deps: D): ToolRegistration[] {
    return buildDomainRegistrations({ metadata: toolMetadata, domain: "publish-content-disconnect", catalogModule: host.catalogModule, catalog: indexCatalogById({ catalog: catalog }), derivedRisk,
      handlers: { publish_content_disconnect: async ctx => {
        await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "publish_content.apply" });
        try {
          const removed = await disconnectAndForgetDestination({
            deps: { repo: deps.publishContentPeerRepo, clock: deps.clock, idGen: deps.idGen, reverseGrant: () => host.reverseGrant({ deps }) },
            input: { workspaceId: deps.workspaceId },
          });
          return { connected: false, site: null, candidateUrl: removed.site?.baseUrl ?? await (deps.findPublishCandidate ?? (async () => null))(),
            message: removed.site ? `This computer no longer publishes to ${removed.site.label}.` : "This computer was not publishing anywhere.",
            nextStep: removed.changed ? removed.target?.nextStep ?? null : null };
        } catch (error) {
          if (host.settingsWriteFailure.isInstance({ error })) throw new ToolInputError({ message: host.settingsWriteFailure.message });
          throw error;
        }
      } },
    });
  }

  /** Contributes a distinct domain so status/connect tools remain registered. */
  function contributePublishContentDisconnectTools(): ToolContributor<D, unknown> {
    return { domain: "publish-content-disconnect", build: buildRegistrations, risk: derivedRisk };
  }

  return { buildRegistrations, contributePublishContentDisconnectTools };
}
