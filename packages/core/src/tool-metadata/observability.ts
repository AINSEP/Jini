import type { ToolMetadataById } from "../tool-metadata-types.js";
import type { ToolApprovalPolicy } from "../contracts/site/tool-metadata-approval-policy.js";

/** A fixed, safe diagnostic; authorization is mandatory, additional confirmation is unnecessary.
 * The exception is clearing the trace history, which needs a person's approval. */
export const toolMetadata = {
  observability_run_self_test: {
    search: { keywords: "observability self-test verify error saving masking secrets" },
    approval: { class: "edit", confirmation: "direct" },
  },
  observability_compare_versions: {
    search: { keywords: "compare releases versions commits regression slowdown new errors baseline" },
    approval: { class: "read", confirmation: "direct" },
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
  observability_read_warning_settings: {
    search: { keywords: "warning limits current threshold sensitivity expected names on off" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_change_warning_settings: {
    title: "Change the warning limits",
    summary: "Changes when the app warns about work that does not stop.",
    search: { keywords: "warning limits threshold sensitivity loop busy processor memory freezes settings" },
    approval: { class: "edit", confirmation: "direct" },
  },
  observability_read_failure_recording: {
    search: { keywords: "local failure recording privacy setting status" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_change_failure_recording: {
    title: "Change local failure recording",
    summary: "Turns saving local failure records on or off.",
    search: { keywords: "enable disable local failure recording privacy setting" },
    approval: { class: "edit", confirmation: "direct" },
  },
  observability_read_examples: {
    search: { keywords: "examples occurrences samples of a request or query" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_trace_spans: {
    search: { keywords: "trace spans waterfall steps" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_launches: {
    search: { keywords: "launches restarts versions ended unexpectedly" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_ai_runs: {
    search: { keywords: "ai runs agent model tokens retries slow reply" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_ai_totals: {
    search: { keywords: "ai totals usage by model token" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_error_groups: {
    search: { keywords: "errors failures exceptions what is broken" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_error_occurrences: {
    search: { keywords: "error occurrences stack when did it fail" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_error: {
    search: { keywords: "error id reference look up one error" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_crashes: {
    search: { keywords: "crash crashed closed by itself killed" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_resource_samples: {
    search: { keywords: "memory processor cpu readings" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_resource_series: {
    search: { keywords: "memory over time cpu usage growing" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_process_memory: {
    search: { keywords: "memory leak growth heap buffers per process" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_freezes: {
    search: { keywords: "freeze hang unresponsive stuck" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_warnings: {
    search: { keywords: "warning loop runaway busy processor memory growth" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_jobs: {
    search: { keywords: "jobs queue background work stuck job" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_job_totals: {
    search: { keywords: "queue size backlog job counts" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_startup_steps: {
    search: { keywords: "startup launch time slow to start" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_product_usage: {
    search: { keywords: "product usage event counts sampling" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_page_paints: {
    search: { keywords: "page views paint layout shift" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_page_paint_totals: {
    search: { keywords: "page speed slow first contentful paint interaction" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_export_status: {
    search: { keywords: "export sentry opentelemetry sending monitoring service" },
    approval: { class: "read", confirmation: "direct" },
  },
  observability_read_losses: {
    search: { keywords: "lost records dropped records missing data incomplete counts" },
    approval: { class: "read", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
