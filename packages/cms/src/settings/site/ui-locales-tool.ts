import { defineTool, ToolInputError } from "@jini-ai/core";
import { buildDomainRegistrations, indexCatalogById, requireNoInput, type AgentToolDefinition, type AgentToolSideEffect, type ToolRegistration } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/core/tool-permissions";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";

/** n05's real gap: supported admin language codes were only discoverable by shell reads.
 * Uses the canonical kernel catalog contract shared by the native feature tools. */
export const uiLocalesAgentToolCatalog: AgentToolDefinition[] = [defineTool({
  name: "settings_list_ui_locales",
  purpose: "List the languages offered for the admin interface.",
  description: [
    "List the languages offered for the admin interface.",
    "Use when: You need to check whether a language is available or look up its code before changing your own admin menus.",
    "Don't use when: You want to translate the public site or change the assistant's reply language.",
    "Arguments: No arguments are required.",
    "Returns: Each language label and code, and the preference name and tool for changing it. Use a returned code with settings_set_ui_preference after reading settings_get_effective for core.language. An offered language may not translate every label.",
    "Side effects: Reads the options without changing your language.",
    "Fails when: You supply arguments or lack permission to read settings.",
  ].join("\n"),
  inputExample: {},
  sideEffects: "none",
  authorization: { permission: "settings.read" },
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
})];

export const uiLocalesDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([
  // -> requireToolPermission + a copy of the host's offered locales; no setting or other durable state is written.
  ["settings_list_ui_locales", "none"],
]);

/** One admin-interface language option, exactly as the host's selector offers it. */
export interface UiLocaleOption {
  readonly code: string;
  readonly label: string;
}

/**
 * The tool's deps: the existing workspace authorization port plus the host's offered locale list
 * (product copy the host owns — the engine never ships its own language set).
 */
export interface UiLocalesToolDeps {
  authorize: AuthorizeFn;
  workspaceId: string;
  locales: readonly UiLocaleOption[];
}

/**
 * Builds a permission-gated, read-only language-option registration. Host tool metadata (search
 * vocabulary, approval policy) is not bound here: the host applies it with `withToolMetadata`.
 * @param deps - The existing workspace authorization port and the host's offered locales; no repository access is needed.
 * @returns One registration returning selector options and existing preference-write coordinates.
 * @throws {ToolInputError} For supplied arguments; {ForbiddenError} when settings.read is denied.
 * @complexity O(n) time and space to copy n offered locale options, with one authorization call.
 * @example buildUiLocalesRegistrations({ authorize, workspaceId: "ws-main", locales: [{ code: "en", label: "English" }] })
 */
export function buildUiLocalesRegistrations(deps: UiLocalesToolDeps): ToolRegistration[] {
  return buildDomainRegistrations({
    domain: "settings-ui-locales",
    catalogModule: "settings/site/ui-locales-tool.ts",
    catalog: indexCatalogById({ catalog: uiLocalesAgentToolCatalog }),
    derivedRisk: uiLocalesDerivedRisk,
    handlers: {
      settings_list_ui_locales: async (ctx) => {
        // The shared no-input reader treats an empty array as a record; this schema accepts objects only.
        if (Array.isArray(ctx.input)) throw new ToolInputError({ message: "this tool accepts no input — omit 'input' or pass {}" });
        requireNoInput({ input: ctx.input });
        await requireToolPermission({
          authorize: adaptLegacyAuthorize({ authorize: deps.authorize }),
          workspaceId: deps.workspaceId,
          principalId: ctx.principal.id,
          permission: "settings.read",
        }, { entityType: "setting-value" });
        return {
          locales: deps.locales.map((locale) => ({ ...locale })),
          setting: "core.language.locale",
          scope: "user",
          writeTool: "settings_set_ui_preference",
        };
      },
    },
  });
}

