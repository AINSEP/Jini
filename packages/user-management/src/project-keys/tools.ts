import { buildDomainRegistrations, indexCatalogById, requireInputRecord, ToolInputError, type AgentToolDefinition, type ToolExecutionContext, type ToolHandler, type ToolExecutionOptions, type ToolMetadataById, type ToolRegistration , type AgentToolSideEffect } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { DevRestartPort } from "@jini-ai/core/contracts/site/dev-supervisor-dev-restart";
import type { PluginCredentialCard } from "@jini-ai/core/contracts/credentials";
import type { SurfaceDetail } from "@jini-ai/core/contracts/cards";
import type { ProjectKeysPort } from "./service.js";

export function createProjectKeysCatalog({ readPermission, restartPermission, descriptions }: {
  readPermission: string; restartPermission: string; descriptions: { list: string; use: string; restart: string };
}, _optional: Record<string, never> = {}): AgentToolDefinition[] {
  return [
  {
    name: "project_keys_list",
    purpose: "List shared project keys currently granted to this site without exposing secrets.",
    description: `List shared project keys granted to this site without revealing secret values. ${descriptions.list}
Use when: Checking which shared project keys are attached to this site or finding a keyId before revoking access with project_key_use.
Don't use when: Removing a granted key from this site — use project_key_use instead; attaching a Shared Key or copying a key from another site — use credential_copy_from_project instead; entering a brand-new secret — use credential_save instead.
Arguments: Takes no arguments (pass an empty object {}).
Returns: { keys: [{ keyId, name, kind, usedByThisSite, usedBy }] } (usedBy is an empty array; secret values are never returned). Pass keyId to project_key_use to detach a key from this site.
Side effects: None; read-only listing of granted key metadata.
Fails when: Input is non-empty or not an object (ToolInputError), caller lacks ${readPermission} authorization, or project keys are unavailable on this site (ToolInputError).
Keywords: shared keys, project credentials, list api keys, "Which shared keys is this site using?", "List the project keys granted to my site"`,
    sideEffects: "none",
    authorization: { permission: readPermission },
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    name: "project_key_use",
    purpose: "Revoke this site's access to a granted shared project key.",
    description: `Detach a granted shared project key from this site (revoke only; use must be false). ${descriptions.use}
Use when: Stopping this site from using a shared project key listed by project_keys_list.
Don't use when: Viewing granted keys — use project_keys_list instead; attaching or copying a shared key to this site — use credential_copy_from_project instead; restarting the site after appliesAt is "restart" — use site_restart instead.
Arguments: keyId (required non-empty string) is a keyId returned by project_keys_list; use must be the boolean literal false (granting with true is rejected).
Returns: { keyId, usedByThisSite, usedBy: [], appliesAt ("now" | "restart" | "failed"), message? }. When appliesAt is "restart", call site_restart to apply the change.
Side effects: Detaches the key from this site in durable storage and reapplies provider settings when applicable. Does not delete the key from Shared Keys or change other sites.
Fails when: Input has extra fields, missing or empty keyId, or use !== false (ToolInputError), caller lacks ${readPermission} or the key-kind's resolved permission, project keys are unavailable (ToolInputError), keyId is not currently granted to this site (ToolInputError), or the call is aborted.
Keywords: revoke shared key, detach project key, remove site credential, "Stop using this shared key on my site", "Disconnect a project key from this site"`,
    inputExample: { keyId: "example-granted-key", use: false },
    sideEffects: "mutates-durable-state",
    authorization: { permission: "resolved-per-kind" },
    inputSchema: { type: "object", additionalProperties: false, required: ["keyId", "use"], properties: { keyId: { type: "string", minLength: 1 }, use: { type: "boolean", const: false } } },
  },
  {
    name: "site_restart",
    purpose: "Request a human-confirmed site restart to apply live provider settings.",
    description: `Request a restart of this site process after explicit human confirmation so updated provider settings take effect. ${descriptions.restart}
Use when: A key or provider update (such as project_key_use returning appliesAt: "restart") requires restarting the site to apply settings live.
Don't use when: Listing or detaching shared keys — use project_keys_list or project_key_use instead; deploying or restarting a remote production server — use deployment_ops_deploy instead.
Arguments: Takes no arguments (pass an empty object {}).
Returns: { restartRequested: true, message } when confirmed and accepted by the supervisor; { restarted: false, message } when no restart supervisor is available; or { restarted: false, reason } if declined, unconfirmed, or rejected.
Side effects: Displays a confirmation card when a supervisor is present; after explicit human confirmation, requests a site process restart with the host-configured restart reason. Changes nothing if declined or unavailable.
Fails when: Input is non-empty or not an object (ToolInputError), caller lacks ${restartPermission} authorization, approval transport fails (SITE_RESTART), or the call is aborted.
Keywords: restart site, reload server, apply settings, "Restart my site so the new key takes effect", "Reload the site to apply provider changes"`,
    sideEffects: "mutates-durable-state",
    authorization: { permission: restartPermission },
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
  ];
}
export const projectKeysRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([["project_keys_list", "none"], ["project_key_use", "mutates-durable-state"], ["site_restart", "mutates-durable-state"]]);

type ProjectKeyRegistrationInput = {
  keys?: ProjectKeysPort; authorize: (input: { ctx: ToolExecutionContext; permission: string }) => Promise<void>;
  loadCards: () => Promise<readonly PluginCredentialCard[]>; surfaces: AssistantSurfaceDeps; restart: DevRestartPort | null;
  host: {
    metadata: ToolMetadataById; catalog: readonly AgentToolDefinition[]; catalogModule: string;
    readPermission: string; restartPermission: string; restartReason: "provider-settings-live-apply";
    copy: { unavailable: string; noArguments: string; revokeInput: string; ungranted: string;
      restartTitle: string; restartWarning: string; restartLabel: string; restartUnavailable: string;
      restartUnconfirmed: string; restartAccepted: string };
    approvalToolHandler: (required: {
      surfaces: AssistantSurfaceDeps;
      prepare: (required: { ctx: ToolExecutionContext }) => Promise<{ restart: DevRestartPort | null }>;
      describe: (required: { ctx: ToolExecutionContext; prepared: { restart: DevRestartPort | null } }) => {
        toolId: string; errorCode: string; title: string; warning: string; details: readonly SurfaceDetail[]; confirmLabel: string;
      };
      run: (required: { ctx: ToolExecutionContext; prepared: { restart: DevRestartPort | null }; executionOptions: ToolExecutionOptions }) => Promise<unknown>;
    }, optional: {
      ask: (required: { prepared: { restart: DevRestartPort | null } }) => boolean;
      declined: (required: { reason: string }) => unknown;
    }) => ToolHandler;
  };
};

export function buildProjectKeyRegistrations(
  { keys, authorize, loadCards, surfaces, restart, host }: ProjectKeyRegistrationInput,
  _optional: Record<string, never> = {},
): ToolRegistration[] {
  const available = () => {
    if (!keys) throw new ToolInputError({ message: host.copy.unavailable });
    return keys;
  };
  const empty = ({ input }: { input: unknown }, _optional: Record<string, never> = {}) => {
    const value = input === undefined ? {} : requireInputRecord({ input });
    if (Object.keys(value).length) throw new ToolInputError({ message: host.copy.noArguments });
  };
  return buildDomainRegistrations({ metadata: host.metadata, domain: "project-keys", catalogModule: host.catalogModule,
    catalog: indexCatalogById({ catalog: host.catalog }), derivedRisk: projectKeysRisk, handlers: {
      project_keys_list: async ctx => {
        empty({ input: ctx.input });
        await authorize({ ctx, permission: host.readPermission });
        return { keys: await available().listGranted({ cards: await loadCards() }) };
      },
      project_key_use: async ctx => {
        const input = requireInputRecord({ input: ctx.input });
        if (Object.keys(input).some(key => key !== "keyId" && key !== "use") || typeof input.keyId !== "string" || !input.keyId || input.use !== false) throw new ToolInputError({ message: host.copy.revokeInput });
        await authorize({ ctx, permission: host.readPermission });
        const row = (await available().listGranted({})).find(row => row.keyId === input.keyId);
        if (!row) throw new ToolInputError({ message: host.copy.ungranted });
        await authorize({ ctx, permission: await available().permissionFor({ keyId: row.keyId }) });
        ctx.signal.throwIfAborted();
        return { ...await available().use({ keyId: row.keyId, use: false }), usedBy: [] };
      },
      site_restart: createRestartApprovalHandler({ surfaces, restart, authorize, host, empty }),
    } });
}

function createRestartApprovalHandler(
  { surfaces, restart, authorize, host, empty }: Pick<ProjectKeyRegistrationInput, "surfaces" | "restart" | "authorize" | "host"> & {
    empty: (required: { input: unknown }) => void;
  },
): ToolHandler {
  // The shared Jini approval lifecycle freezes the call and binds the actor; no supervisor = no card.
  return host.approvalToolHandler({ surfaces,
    prepare: async ({ ctx }) => {
      empty({ input: ctx.input });
      await authorize({ ctx, permission: host.restartPermission });
      return { restart };
    },
    describe: () => ({ toolId: "site_restart", errorCode: "SITE_RESTART", title: host.copy.restartTitle, warning: host.copy.restartWarning, details: [], confirmLabel: host.copy.restartLabel }),
    run: async ({ ctx, prepared }) => {
      if (!prepared.restart) return { restarted: false, message: host.copy.restartUnavailable };
      ctx.signal.throwIfAborted();
      await authorize({ ctx, permission: host.restartPermission });
      // The run can end while permission is re-checked; a restart cannot be taken back.
      ctx.signal.throwIfAborted();
      const decision = await prepared.restart.requestRestart({ reason: host.restartReason }, { awaitAcceptance: true });
      if (!decision) return { restarted: false, reason: host.copy.restartUnconfirmed };
      if (!decision.accepted) return { restarted: false, reason: decision.reason };
      return { restartRequested: true, message: host.copy.restartAccepted };
    },
  }, { ask: ({ prepared }) => prepared.restart !== null, declined: ({ reason }) => ({ restarted: false, reason }) });
}
