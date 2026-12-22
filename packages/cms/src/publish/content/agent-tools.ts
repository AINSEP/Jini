import { defineTool } from "@jini-ai/core";
import type { AgentToolDefinition as SharedAgentToolDefinition, AgentToolSideEffect } from "@jini-ai/core";
/**
 * @file Publishing readiness, connection, and human-confirmed pulls from the live site.
 *
 * ## Why readiness and connection are separate
 *
 * The owner's requirement was "it should be automatic, discoverable by AI, and a regular user
 * doesn't have to think about it". "Discoverable" is the part a single tool cannot deliver: a model
 * that can only act has no way to answer "can I publish?" without attempting it, so the honest
 * answer to a person asking "is my site set up?" would be a failed attempt. So the read comes first
 * and stands alone, and the repair is its own verb.
 *
 * ## Why the assistant can publish
 *
 * The tool was once removed to avoid a second confirmation surface with duplicated safety rules.
 * It shares the dialog's feature-side planning, selection and re-plan checks and the destination's
 * existing import gateway. This package raises no approval card for it: the tool declares policy
 * confirmation, so a card appears only if the host wraps it. Overwrite still requires explicit input.
 *
 * ## The vocabulary rule
 *
 * The DESCRIPTIONS below are read by the model and may name mechanism. The status/connect tools'
 * returned sentences are read by a person and must avoid: no key, token, grant, principal, capability, workspace
 * id, installation id, generation, peer or bundle, and no error codes.
 * Pull tools return structured plan/report fields for the model.
 * `__tests__/publish-agent-tools.test.ts` asserts that over every reachable sentence rather
 * than trusting review — the same guard `publish-trust/__tests__/provisioning.test.ts` already
 * applies to its own refusals.
 */

export type AgentToolDefinition = SharedAgentToolDefinition & { sideEffects: AgentToolSideEffect; actorClassRule?: "confirmer-must-equal-own-delegatedBy" };

export const PUBLISH_CONTENT_PUBLISH_TOOL_ID = "publish_content_publish";
export const PUBLISH_CONTENT_STATUS_TOOL_ID = "publish_content_status";
export const PUBLISH_BACKSTOP_GAPS_TOOL_ID = "publish_backstop_gaps";
export const PUBLISH_CONTENT_CONNECT_TOOL_ID = "publish_content_connect";

export const PUBLISH_CONTENT_PLAN_PULL_TOOL_ID = "publish_content_plan_pull";
export const PUBLISH_CONTENT_EXECUTE_PULL_TOOL_ID = "publish_content_execute_pull";

const NO_ARGUMENTS_SCHEMA = { type: "object", additionalProperties: false, properties: {} } as const;

export const publishContentAgentToolCatalog: AgentToolDefinition[] = [
  defineTool({
    name: PUBLISH_CONTENT_PUBLISH_TOOL_ID,
    inputExample: { items: ["page:example-page"] },
    purpose: "Publish selected local content to the connected public site.",
    description: [
      "Publish selected local content to the connected public site.",
      "Use when: You want to send local changes live. Call publish_content_status before choosing items.",
      "Don't use when: You want to bring live changes back to this computer. Use publish_content_plan_pull.",
      "Arguments: To publish a specific item, resolve its exact key and pass it in items, such as \"page:<id>\". Use types to select content kinds and excludeItems to leave specific entries out. Choose peerId if there is more than one destination. Publish everything pending only when the owner explicitly asks for everything. Set overwrite:true ONLY when the user explicitly asks to replace conflicting live content; defaults to skipping conflicts and reporting why. ",
      "Returns: Published items with live publicUrl, skipped items with reasons, unchanged items, and verification problems. Give the live publicUrl first in your reply; an admin edit link is secondary. Never invent a live link or claim unverified items landed.",
      "Side effects: Sends the selected content to the public site straight away unless the site shows an approval card first, and may replace conflicting content if the user requested it. The user must have asked for this publish.",
      "Fails when: Approval is asked for and declined, the destination is not ready, the selection cannot be verified, or access is denied.",
    ].join("\n"),
    sideEffects: "mutates-durable-state",
    authorization: { permission: "publish_content.apply" },
    inputSchema: { type: "object", additionalProperties: false, properties: {
      peerId: { type: "string", minLength: 1, description: "Saved destination id. Omit for the connected site." },
      types: { type: "array", description: "Kinds of content to publish.", maxItems: 1000, items: { type: "string", minLength: 1, description: "A content kind." } },
      items: { type: "array", description: "Exact content identifiers to publish.", maxItems: 1000, items: { type: "string", minLength: 1, description: "An exact title, slug, id, or type:id." } },
      excludeItems: { type: "array", description: "Exact content identifiers to leave out.", maxItems: 1000, items: { type: "string", minLength: 1, description: "An exact title, slug, id, or type:id." } },
      overwrite: { type: "boolean", description: "Only true when the user explicitly requested overwriting live conflicts." },
    } },
  }),
  defineTool({ name: PUBLISH_BACKSTOP_GAPS_TOOL_ID, inputExample: {},
    purpose: "Read which kinds of content people had to send by hand.",
    description: [
      "Read which kinds of content people had to send by hand.",
      "Use when: You want to see where regular publishing lacks coverage.",
      "Don't use when: You need to check whether the live site is connected. Use publish_content_status.",
      "Arguments: No arguments are required. A person has to confirm every manual send and enter any required live address.",
      "Returns: The types sent by hand, how often they were sent, and the latest reason.",
      "Side effects: Reads the history without starting a manual send.",
      "Fails when: Access is denied or the history cannot be read.",
    ].join("\n"),
    sideEffects: "none", authorization: { permission: "publish_content.read" }, inputSchema: NO_ARGUMENTS_SCHEMA }),
  defineTool({
    name: PUBLISH_CONTENT_PLAN_PULL_TOOL_ID,
    inputExample: {},
    purpose: "Preview changes from pulling public site content to this computer.",
    description: [
      "Preview changes from pulling public site content to this computer.",
      "Use when: You want to review what would change locally before bringing back site content.",
      "Don't use when: You already reviewed a current pull plan and want to apply it. Use publish_content_execute_pull. To send changes live, use publish_content_publish.",
      "Arguments: Omit peerId to use the connected destination. Choose a saved peerId if there is more than one destination.",
      "Returns: A bundleId, expiration, source label, change counts, up to 50 conflicts, and unavailable or deferred files.",
      "Side effects: Saves a temporary plan and verified files without replacing local content.",
      "Fails when: The live site is unavailable, no destination can be chosen, or access is denied.",
    ].join("\n"),
    sideEffects: "mutates-durable-state",
    authorization: { permission: "publish_content.apply" },
    inputSchema: { type: "object", additionalProperties: false, properties: { peerId: { type: "string", minLength: 1, description: "Saved destination id. Omit for the connected site." } } },
  }),
  defineTool({
    name: PUBLISH_CONTENT_EXECUTE_PULL_TOOL_ID,
    inputExample: { bundleId: "example-pull-bundle" },
    purpose: "Apply a reviewed plan to pull public site content to this computer.",
    description: [
      "Apply a reviewed plan to pull public site content to this computer.",
      "Use when: You have a current pull plan and the owner wants to bring the planned changes back.",
      "Don't use when: You want to see the proposed changes first. Use publish_content_plan_pull.",
      "Arguments: Pass the bundleId and any overwriteEntityKeys from the plan. Confirmation must come from the owner through the dialog.",
      "Returns: executed true with totals and item results, or executed false if the owner declines or does not answer.",
      "Side effects: After confirmation, applies planned changes and replaces the selected local items.",
      "Fails when: The plan has expired, local content changed, a backup cannot be made, or authorization fails.",
    ].join("\n"),
    sideEffects: "mutates-durable-state",
    authorization: { permission: "publish_content.apply" },
    actorClassRule: "confirmer-must-equal-own-delegatedBy",
    inputSchema: { type: "object", additionalProperties: false, required: ["bundleId"], properties: {
      bundleId: { type: "string", minLength: 1, description: "The bundleId returned by publish_content_plan_pull." },
      overwriteEntityKeys: { type: "array", description: "Keys of planned conflicts the user wants replaced.", maxItems: 1000, items: { type: "string", minLength: 1, description: "An entity key from the plan conflicts." } },
    } },
  }),
  defineTool({
    name: PUBLISH_CONTENT_STATUS_TOOL_ID,
    inputExample: {},
    purpose: "Check whether this computer can publish content to the connected site.",
    description: [
      "Check whether this computer can publish content to the connected site.",
      "Use when: You want to check readiness before publishing or find out why publishing is unavailable.",
      "Don't use when: You need to connect this computer to the public site. Use publish_content_connect.",
      "Arguments: No arguments are required.",
      "Returns: Whether publishing works, the destination if known, and plain-language summary, missing details, and nextStep. Relay those fields as written.",
      "Side effects: Reads local readiness without contacting another site or exposing credentials.",
      "Fails when: Access to publishing status is denied or the status cannot be read.",
    ].join("\n"),
    sideEffects: "none",
    authorization: { permission: "publish_content.read" },
    inputSchema: NO_ARGUMENTS_SCHEMA,
  }),
  defineTool({
    name: PUBLISH_CONTENT_CONNECT_TOOL_ID,
    inputExample: { siteUrl: "https://www.example.com" },
    purpose: "Connect this computer to the public site so it can publish changes.",
    description: [
      "Connect this computer to the public site so it can publish changes.",
      "Use when: Publishing status says this computer is not connected or the public site no longer recognizes it.",
      "Don't use when: You already have a working connection and need to publish content. Use publish_content_publish.",
      "Arguments: Usually omit siteUrl to use the saved deployment address. Set it only if the user names a different site.",
      "Returns: The connection outcome and nextStep. Relay the returned instruction after connecting.",
      "Side effects: Replaces this computer’s own connection details and preserves other computers. Deploy once more before the connection takes effect. This call does not publish content.",
      "Fails when: The destination is invalid or unavailable, or you lack permission to connect.",
    ].join("\n"),
    sideEffects: "mutates-durable-state",
    authorization: { permission: "publish_content.apply" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        siteUrl: {
          type: "string",
          description:
            "Optional. The live site's address, e.g. 'https://example.com'. Omit it to use the address " +
            "this repository's deployment configuration already names, which is what the person almost " +
            "always means. Only pass it when they explicitly name a different site.",
        },
      },
    },
  }),
];
