/** Host-bound assistant watch, checkpoint and durable recovery. */
export { createAssistantRunFinalizer } from "./factory.js";
export type { AssistantRunFinalizer, AssistantRunFinalizerOptions } from "./factory.js";
export { assistantRunFinalizerFor } from "./shared.js";
export type { RunDaemonClient, RunDaemonRequest, RunFinalizerLedger, TranslateRunFrame } from "./ports.js";
