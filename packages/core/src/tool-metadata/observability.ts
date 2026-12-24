import type { ToolMetadataById } from "../tool-metadata-types.js";
import type { ToolApprovalPolicy } from "../contracts/site/tool-metadata-approval-policy.js";

/** A fixed, safe diagnostic; authorization is mandatory, additional confirmation is unnecessary.
 * The exception is clearing the trace history, which needs a person's approval. */
export const toolMetadata = {
  observability_send_test_error: {
    search: { keywords: "observability telemetry test error analytics delivery" },
    approval: { class: "edit", confirmation: "direct" },
  },
  observability_read_timings: {
    search: { keywords: "slow performance latency timings percentiles p95 duration speed how long" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_slowest: {
    search: { keywords: "slowest slow request trace waterfall bottleneck page load query" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_clear_trace: {
    title: "Clear the recorded history",
    summary: "This deletes the recorded history, and it cannot be brought back.",
    search: { keywords: "clear delete reset trace history timings performance data" },
    // The registration itself sets `requiresConfirmation`, so no host wrapper is needed. A host
    // whose `applyApprovalPolicy` asks for deletes shows its own card in place of that gate.
    approval: { class: "delete", confirmation: "policy" },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
