/**
 * @file The External MCP domain's agent-tool catalog (SPEC-016 REQ-22 naming/callability
 * convention — the same shape `features/site-inspection/agent-tools.ts` and every other domain
 * catalog already use).
 *
 * ## Why this domain exists
 *
 * The owner's ask: a non-technical site owner should be able to type "connect me to Higgsfield"
 * into the admin assistant chat and have the agent configure the external MCP server itself,
 * asking only for what it genuinely cannot know. The host's external MCP settings form (the admin form) already lets a human do this by
 * hand; these five tools are the same capability, reachable by the agent.
 *
 * ## Five tools, not one CRUD tool per field
 *
 * - `content_read.external_mcp` — read. What is configured, never a secret value.
 * - `external_mcp_save` — the ONE write tool for both "add a new server" and "update an existing
 *   one". Mirrors `saveExternalMcpServer`'s own idempotent-by-id PUT design (the host's
 *   external MCP store's own doc: "two routes would be two validators of one contract") — the
 *   same reasoning applies one layer up: two tools would be two validators of one contract, and an
 *   agent updating a server it just created would have to remember which tool it used the first
 *   time. HUMAN-CONFIRMED: this never writes silently. See the host's tool-registrations handler.
 * - `external_mcp_test_connection` — probes an already-saved, enabled hosted server live:
 *   connects once, lists advertised tools and closes. May refresh an OAuth grant; a session
 *   without a live-probe port only checks that the saved configuration resolves.
 * - `external_mcp_oauth_connect` / `external_mcp_oauth_poll_device` — the two moves the hard
 *   constraint "the agent's job ends at handing over one link and then detecting completion"
 *   requires: start an authorization and hand back the one thing a human needs (a link, or a device
 *   code), and — for the device-code grant specifically, which has no callback of its own — poll it
 *   once per call so completion can be detected without inventing a script the model would loop on
 *   its own. For the browser-redirect grant, completion is detected simply by calling
 *   `content_read.external_mcp` again and reading `oauth.status`.
 *
 * ## What no tool here ever accepts as input
 *
 * `env` (the stdio credential block), `accessToken` and `oauthClientSecret` are absent from every input schema
 * below, on purpose, not by omission. A tool argument is text the model chose to write, and — same
 * as `deployment_propose_custom_provider_credential`'s identical rule — a secret typed into a tool
 * call is a secret written into the conversation transcript. Every secret field is entered by the
 * HUMAN directly into the confirmation form `external_mcp_save` renders; the agent never sees or
 * handles it (see the host's save form). `additionalProperties: false` on `external_mcp_save`'s schema
 * makes an attempt to pass one a loud, rejected call rather than a silently dropped field.
 */

import type { AgentToolDefinition as SharedAgentToolDefinition } from "@jini-ai/core";
import type { ExternalMcpHostCopy } from "./external-mcp-host-copy.js";
import { saveInputSchema } from "./save-schema.js";

/** Mirrors the `AgentToolSideEffect` union every domain declares its own copy of — see
 *  `WirableToolDefinition`'s doc in `@jini-ai/cms/core` for why a shared import is deliberately not
 *  used here. */
export type AgentToolSideEffect = "none" | "mutates-durable-state";

export type AgentToolDefinition = SharedAgentToolDefinition & { sideEffects: AgentToolSideEffect };

/**
 * The same site-owner-level permission the host's HTTP routes gate on (the host's external MCP route
 * guard) — restated rather than imported because that module lives in the host's routes, a
 * direction this domain does not import from (see the host's tool deps header). Reusing the STRING is
 * what keeps the two gates from drifting, which is the property that module's own doc calls
 * load-bearing: a stored row's `command` is spawned as a real child process at daemon boot, so
 * whoever can write here can execute arbitrary code as the host process — exactly as consequential
 * through a chat message as through a form submission, and the gate must not be weaker for one path
 * than the other.
 */
export const EXTERNAL_MCP_MANAGE_PERMISSION = "admin.integrations.manage";

const LIST_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {},
} as const;

const SERVER_ID_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: {
    id: { type: "string", minLength: 1, maxLength: 64, description: "An already-configured server's id." },
  },
} as const;
const EXAMPLE_SERVER = { id: "example-server" } as const;

const EXTERNAL_MCP_LIST_TOOL: AgentToolDefinition = {
  name: "external_mcp_list",
  purpose: "List configured external MCP servers, their settings, env var names, and OAuth status.",
  description: `Lists this workspace's configured external MCP servers with their serverId, label, transport, authMode, enabled state, allowedToolNames, writeAllowedToolNames, configured environment variable names (never values), and OAuth status ('disconnected' | 'pending' | 'connected' | 'needs_reauth').
Use when: Inspecting existing external MCP servers before calling external_mcp_save, or checking oauth.status after a human completes a browser authorization_code sign-in started by external_mcp_oauth_connect.
Don't use when: Checking which remote tools are actually admitted to the assistant's live roster — use external_mcp_get_admissions instead; testing live server reachability — use external_mcp_test_connection or external_mcp_probe_connection instead; creating or updating a server — use external_mcp_save instead.
Arguments: Takes no arguments (empty object {}). Any unexpected property is rejected.
Returns: { servers } — array of server views without any credential values, client secrets, or OAuth tokens.
Side effects: None; read-only repository lookup that never unseals stored secrets.
Fails when: Caller lacks admin.integrations.manage permission (ForbiddenError) or passes unexpected input fields (ToolInputError).
Keywords: list mcp servers, connected integrations, check oauth status. Examples: "Which external MCP servers are connected?" "Did my sign-in to that external integration finish?"`,
  sideEffects: "none",
  authorization: { permission: EXTERNAL_MCP_MANAGE_PERMISSION },
  inputExample: {},
  inputSchema: LIST_INPUT_SCHEMA,
};

const EXTERNAL_MCP_TEST_CONNECTION_TOOL: AgentToolDefinition = {
  name: "external_mcp_test_connection",
  purpose: "Test a saved, enabled external MCP server live by connecting and listing its tools.",
  description: `Probes a saved, enabled external MCP server once by connecting, listing its advertised tools, and closing.
Use when: Verifying that an already-saved, enabled external MCP server is reachable and authenticating properly, or checking advertised tools before granting access.
Don't use when: Reading saved configuration or OAuth status without probing — use external_mcp_list instead; viewing the assistant's live admitted tool roster — use external_mcp_get_admissions instead; running the rate-limited admin probe that throws on failure — use external_mcp_probe_connection instead; saving or updating a server — use external_mcp_save instead.
Arguments: id (required, 1-64 chars) is the saved server ID from external_mcp_list; never accepts a draft configuration or credentials.
Returns: { ok: true, body: { tools, probedAt } } on a live probe (in a session without live probing, { ok: true } means only that the saved configuration resolves, not that the server is reachable); refusals return { ok: false, reason } for unknown/disabled/unresolvable servers or { ok: false, status, body, credentialSetup? } on probe failure (e.g. MCP_AUTH_REJECTED, MCP_TIMEOUT, MCP_SERVER_UNREACHABLE).
Side effects: OAuth token resolution may contact the authorization provider and persist a refreshed grant; launches an approved local stdio command when probing stdio; does not invoke remote tools or alter the live assistant roster.
Fails when: Caller lacks admin.integrations.manage permission (ForbiddenError), id is missing or empty (ToolInputError), or the execution signal is aborted before probing.
Keywords: test mcp connection, verify integration, check mcp server. Examples: "Test whether my external MCP server connection works." "Check if the connected integration can reach its tools."`,
  sideEffects: "mutates-durable-state",
  authorization: { permission: EXTERNAL_MCP_MANAGE_PERMISSION },
  inputExample: EXAMPLE_SERVER,
  usageNotes: "Use the ID of a saved server from the current workspace's external MCP list.",
  inputSchema: SERVER_ID_INPUT_SCHEMA,
};

const EXTERNAL_MCP_OAUTH_POLL_DEVICE_TOOL: AgentToolDefinition = {
  name: "external_mcp_oauth_poll_device",
  purpose: "Poll an active external MCP OAuth device-code sign-in once for completion.",
  description: `Performs a single HTTP poll for an active device-code OAuth authorization started by external_mcp_oauth_connect and returns immediately without looping.
Use when: Checking whether the human has approved a device-code OAuth sign-in, waiting at least intervalSeconds or retryAfterSeconds between calls.
Don't use when: Starting a new OAuth authorization — use external_mcp_oauth_connect instead; checking completion of a browser redirect (authorization_code) sign-in — use external_mcp_list instead.
Arguments: id (required, 1-64 chars) is the same saved OAuth server ID passed to external_mcp_oauth_connect.
Returns: { status: 'connected' } once authorized and ready to use, or { status: 'pending', retryAfterSeconds } while still waiting.
Side effects: Persists the granted OAuth token and triggers an MCP roster refresh on 'connected'; resets OAuth state on terminal failure.
Fails when: Caller lacks admin.integrations.manage permission (ForbiddenError), id is missing or empty (ToolInputError), no OAuth service is wired (Error), no flow is active (OAUTH_INVALID_STATE), or approval is declined or expires (OAUTH_ACCESS_DENIED, OAUTH_EXPIRED_TOKEN). Restart a terminal flow with external_mcp_oauth_connect.
Keywords: poll device code, check oauth approval, finish device login. Examples: "Check if my device code sign-in went through." "I entered the login code — is the integration connected now?"`,
  sideEffects: "mutates-durable-state",
  authorization: { permission: EXTERNAL_MCP_MANAGE_PERMISSION },
  inputExample: EXAMPLE_SERVER,
  usageNotes: "Use the same server ID whose device-code sign-in you started.",
  inputSchema: SERVER_ID_INPUT_SCHEMA,
};

/** `external_mcp_save`: the one write tool; its text and schema name the host's settings screen and read tool. */
function externalMcpSaveTool({ copy }: { copy: ExternalMcpHostCopy }): AgentToolDefinition {
  return {
    name: "external_mcp_save",
    purpose: "Propose creating or updating an external MCP server through human confirmation.",
    description: `Proposes creating or updating an external MCP server configuration or changing an existing server's access grants through a human approval card or secure credential form; never saves silently.
Use when: Adding a new external MCP server, updating an existing server's endpoint/command/auth settings, or toggling enabled, allowedToolNames, and writeAllowedToolNames Call ${copy.listToolName} first if you are updating an existing id.
Don't use when: Reading configured servers — use ${copy.listToolName} instead; starting OAuth sign-in for a saved OAuth server — use external_mcp_oauth_connect instead; testing a saved connection — use external_mcp_test_connection instead.
Arguments: id (required, 1-64 chars) creates a new row or updates an existing one. For access-only updates to an existing source pass enabled, allowedToolNames, and/or writeAllowedToolNames (optional matching transport). For connection setup pass transport ('stdio' | 'streamable_http' | 'sse'), command/args or url, optional label, and authMode ('none' | 'static_env' | 'oauth') plus OAuth/env-name metadata. Never pass secret values (env, accessToken, oauthClientSecret are rejected by schema; the human enters secrets directly in the rendered form). A new stdio server with enabled omitted is saved turned off; the person then turns it on in ${copy.settingsLocation}.
Returns: { saved: true, server, connection?, message? } on approval and write (connection is 'connected', 'not_tested', or a probe failure code such as 'MCP_AUTH_REJECTED' or 'MCP_TIMEOUT' on form saves); { saved: false, cancelled: true } if declined; { saved: false, cancelled: false, reason: 'invalid' | 'error', message, field? } on validation/blank/storage failure; { saved: false, cancelled: false, reason: 'expired' | 'abandoned', note } if unanswered or aborted.
Side effects: Opens a human approval card (for access-only updates, keeping stored credentials untouched) or a secure human credential form (for setup), persists the server row on confirmation, refreshes or lowers the MCP roster, and probes non-stdio connections after saving when a probe is available.
Fails when: Caller lacks admin.integrations.manage permission (ForbiddenError), approving admin session cannot be verified, fields are invalid or list write tools not in allowedToolNames or unverified tool names (ToolInputError / ExternalMcpValidationError), the reviewed row changed before save (ExternalMcpSaveBasisChangedError), or access lowering is rejected (ToolAccessLoweringError).
Keywords: connect mcp server, save integration, update mcp permissions. Examples: "Connect my workspace to an external MCP server." "Allow this integration to use the search tool."`,
    sideEffects: "mutates-durable-state",
    authorization: { permission: EXTERNAL_MCP_MANAGE_PERMISSION },
    inputExample: { ...EXAMPLE_SERVER, enabled: false },
    usageNotes: `This illustrates an access-only update. Use the actual saved server ID from ${copy.listToolName}.`,
    inputSchema: saveInputSchema({ copy }),
  };
}

/** `external_mcp_oauth_connect`: its completion-detection guidance names the host's read tool. */
function externalMcpOauthConnectTool({ copy }: { copy: ExternalMcpHostCopy }): AgentToolDefinition {
  return {
    name: "external_mcp_oauth_connect",
    purpose: "Start OAuth sign-in for a saved external MCP server and return the link or device code.",
    description: `Starts an OAuth authorization flow for an already-saved external MCP server with authMode 'oauth' and returns the sign-in link or device code to hand to the human.
Use when: Connecting or re-authenticating a saved OAuth external MCP server after saving it with external_mcp_save.
Don't use when: Polling a started device-code flow — use external_mcp_oauth_poll_device instead; checking whether a browser redirect sign-in finished — use ${copy.listToolName} instead; creating or updating the server configuration — use external_mcp_save instead.
Arguments: id (required, 1-64 chars) is the saved OAuth server ID from ${copy.listToolName}.
Returns: Either { kind: 'redirect_required', authorizationUrl, expiresAt } (give authorizationUrl to the human, then detect completion by calling ${copy.listToolName} again and checking oauth.status) or { kind: 'device_code', userCode, verificationUri, verificationUriComplete, expiresAt, intervalSeconds } (give the link and userCode to the human, then call external_mcp_oauth_poll_device no sooner than intervalSeconds).
Side effects: Marks the server's OAuth status as 'pending' and may persist a minted OAuth client identity; does not complete sign-in without human action.
Fails when: Caller lacks admin.integrations.manage permission (ForbiddenError), id is missing/unknown, server is not authMode 'oauth', or authorization_code lacks a public origin (ToolInputError from ExternalMcpValidationError), or no OAuth service is wired / provider is unreachable (Error).
Keywords: oauth connect mcp, sign in integration, authorize external server. Examples: "Sign me in to the external MCP server." "Give me the OAuth link to authorize this integration."`,
    sideEffects: "mutates-durable-state",
    authorization: { permission: EXTERNAL_MCP_MANAGE_PERMISSION },
    inputExample: EXAMPLE_SERVER,
    usageNotes: `Use the ID of a saved OAuth server from ${copy.listToolName}.`,
    inputSchema: SERVER_ID_INPUT_SCHEMA,
  };
}

/**
 * Every agent-callable tool this domain exposes. All five are wired — there is no `unwiredToolIds`
 * set in the host's tool registrations, which means any future catalog entry added without a handler is a
 * build failure.
 */
export function createExternalMcpAgentToolCatalog({ copy }: { copy: ExternalMcpHostCopy }, _optional = {}): readonly AgentToolDefinition[] {
  return [
    EXTERNAL_MCP_LIST_TOOL,
    externalMcpSaveTool({ copy }),
    EXTERNAL_MCP_TEST_CONNECTION_TOOL,
    externalMcpOauthConnectTool({ copy }),
    EXTERNAL_MCP_OAUTH_POLL_DEVICE_TOOL,
  ];
}
