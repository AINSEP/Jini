import type { ExternalMcpHostCopy } from "./external-mcp-host-copy.js";
import type { ExternalMcpSaveInput } from "./save-form.js";

type SaveSchemaFields = Record<Exclude<keyof ExternalMcpSaveInput, "env" | "accessToken" | "oauthClientSecret">, object>;

const EXTERNAL_MCP_TRANSPORTS = ["stdio", "streamable_http", "sse"] as const;
const EXTERNAL_MCP_AUTH_MODES = ["none", "static_env", "oauth"] as const;
const EXTERNAL_MCP_OAUTH_GRANTS = ["authorization_code", "device_code"] as const;

/** Connection fields. The catalog adds two descriptions that depend on the host. */
const SAVE_CONNECTION_PROPERTIES = {
  id: { type: "string", minLength: 1, maxLength: 64 },
  enabled: { type: "boolean", description: "For an existing source, approve turning its access on or off without changing its connection or stored credentials." },
  label: { type: "string", description: "Display name shown in Settings. Optional — defaults to the id." },
  transport: {
    type: "string",
    enum: [...EXTERNAL_MCP_TRANSPORTS],
    description:
      "Required for connection setup; omit for access-only changes to an existing source. 'stdio' launches a local command as a child process (e.g. an npx-installed MCP server) — for a hosted/remote service reachable over the network, this is almost always 'streamable_http' instead. Use 'sse' only for a server that offers the legacy SSE transport.",
  },
  command: { type: "string", description: "Required when transport is 'stdio'. e.g. 'npx'." },
  args: { type: "string", description: "Space-separated command-line arguments. Only meaningful for 'stdio'." },
  url: { type: "string", description: "Required when transport is 'streamable_http' or 'sse'. The server's absolute https:// URL." },
  allowedToolNames: {
    type: "string",
    description:
      "Comma-separated remote tool names this connection may call. Nothing runs unless it is listed here — an empty value is a legitimate, meaningful choice (contributes zero tools), not an oversight to flag back to the human.",
  },
  writeAllowedToolNames: { type: "string" },
} as const satisfies Partial<SaveSchemaFields>;

/** The auth half of `external_mcp_save`'s properties: no `copy` wording, and no secret-valued field. */
const SAVE_AUTH_PROPERTIES = {
  authMode: {
    type: "string",
    enum: [...EXTERNAL_MCP_AUTH_MODES],
    description:
      "'none' for a server that needs no credentials at all. 'static_env' for one that takes a pasted API key or token (the human types it directly into the confirmation form — never pass a credential value as a tool argument). 'oauth' for a server whose credentials are obtained by a browser sign-in or device code — see external_mcp_oauth_connect.",
  },
  accessTokenEnvName: { type: "string", description: "For stdio + static_env: the environment variable NAME that receives the token entered by the human. Never a credential value." },
  oauthProviderId: {
    type: "string",
    description: "Only meaningful when authMode is 'oauth'. A registered OAuth provider id. Leave unset to instead supply this connection's own endpoints below.",
  },
  oauthGrant: {
    type: "string",
    enum: [...EXTERNAL_MCP_OAUTH_GRANTS],
    description: "Only meaningful when authMode is 'oauth'. 'authorization_code' is an ordinary browser sign-in; 'device_code' is for a server with no way to receive a redirect.",
  },
  oauthClientId: { type: "string", description: "Only meaningful when authMode is 'oauth'. Not secret — it travels in the authorization URL by design." },
  oauthScopes: { type: "string", description: "Only meaningful when authMode is 'oauth'. Space- or comma-separated." },
  oauthTokenEnvName: {
    type: "string",
    description: "Only meaningful when authMode is 'oauth' and transport is 'stdio' — the environment variable name the launched command reads its access token from.",
  },
  oauthAuthorizationEndpoint: { type: "string", description: "Only needed when authMode is 'oauth', the grant is 'authorization_code', and oauthProviderId is unset." },
  oauthTokenEndpoint: { type: "string", description: "Only needed when authMode is 'oauth' and oauthProviderId is unset." },
  oauthDeviceAuthorizationEndpoint: { type: "string", description: "Only needed when authMode is 'oauth', the grant is 'device_code', and oauthProviderId is unset." },
} as const satisfies Partial<SaveSchemaFields>;

/**
 * Only non-secret fields go in the model schema. Connection setup requires a transport, while
 * access-only proposals can omit it.
 */
export function saveInputSchema({ copy }: { copy: ExternalMcpHostCopy }, _optional = {}) {
  const connection = structuredClone(SAVE_CONNECTION_PROPERTIES);
  return {
    type: "object",
    additionalProperties: false,
    required: ["id"],
    properties: {
      ...connection,
      id: {
        ...connection.id,
        description: `Lowercase letters, digits and dashes. An id that already names a configured server UPDATES it (replacing its stored row, the same PUT semantics ${copy.settingsLocation} itself uses); a new id creates one.`,
      },
      writeAllowedToolNames: {
        ...connection.writeAllowedToolNames,
        description: `Comma-separated remote tool names SEPARATELY authorized to write (the remote's own readOnlyHint:false is otherwise refused elsewhere). A name here must also be in allowedToolNames, or the save is rejected. For an UPDATE, call ${copy.listToolName} first if you want to preserve an existing connection's write grants — an id that no longer names any row (e.g. recreating one that was deleted) has nothing to prefill from, so leaving this unset there means zero write access, not a carry-over of what used to be granted. An empty value is otherwise a legitimate, meaningful choice (no write access), not an oversight to flag back to the human.`,
      },
      ...SAVE_AUTH_PROPERTIES,
    } satisfies SaveSchemaFields,
  } as const;
}

type OptionalStringField = Exclude<keyof ExternalMcpSaveInput, "id" | "transport" | "enabled">;

/** Catalog fields that the direct setup handler can prefill after credential screening. */
export const SAVE_MODEL_OPTIONAL_FIELDS = (Object.keys({
  ...SAVE_CONNECTION_PROPERTIES, ...SAVE_AUTH_PROPERTIES,
}) as (keyof ExternalMcpSaveInput)[]).filter((key): key is OptionalStringField =>
  key !== "id" && key !== "transport" && key !== "enabled");
