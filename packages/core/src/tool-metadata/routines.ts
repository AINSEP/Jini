import type { ToolMetadataById } from "@jini-ai/core";
import type { ToolApprovalPolicy } from "@jini-ai/core/contracts/site/tool-metadata-approval-policy";

/** Only deletion holds a call open for a confirmation response. */
export const toolMetadata = {
  routine_list: {
    search: {
      keywords: "routines list scheduled recurring ai jobs hourly daily weekly desktop schedule",
      queries: ["List my routines.", "What recurring AI jobs do I have scheduled?"],
    },
    approval: { class: "read", confirmation: "direct" },
  },
  routine_create: {
    search: {
      keywords: "routine create new schedule recurring ai job hourly daily weekdays weekly timezone prompt agent model",
      queries: ["Create a routine that runs every weekday morning.", "Schedule a recurring AI job."],
    },
    approval: { class: "edit", confirmation: "direct" },
  },
  routine_set_enabled: {
    search: {
      keywords: "routine pause resume enable disable turn on off scheduled recurring job",
      queries: ["Pause my daily routine.", "Resume the routine I paused."],
    },
    approval: { class: "edit", confirmation: "direct" },
  },
  routine_delete: {
    search: {
      keywords: "routine delete remove cancel scheduled recurring job",
      queries: ["Delete a routine.", "Remove the weekly routine."],
    },
    approval: { class: "edit", confirmation: "direct" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;

/** The four routine tool ids, from the one declaration, so discovery filters never copy a literal list. */
export const ROUTINE_TOOL_IDS: ReadonlySet<string> = new Set(Object.keys(toolMetadata));
