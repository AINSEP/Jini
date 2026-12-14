import { markRouteErrorAnswer, recordRouteIncident, type ServerApiError } from "@jini-ai/core/contracts/server";
import { formatIncidentCopy, isIncidentId, UNAVAILABLE_ERROR_ID, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { AgentPluginInstallRefusal } from "./install.js";

// Only the producer's own refusal can transfer its receipt to the raw mount. Wire fields are
// copyable, so a clone or unrelated 500 must still go through the mount's fallback.
const receipts = new WeakMap<AgentPluginInstallRefusal, ServerApiError>();

/** Project an installer fault without exposing a host path or an unavailable reference. */
export function publishFailure(
  { error }: { error: unknown },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {},
): AgentPluginInstallRefusal {
  const message = "Could not install the plugin. Try again.";
  const failure = reporter ? recordRouteIncident({ error, step: "Install uploaded plugin", message, reporter }) : undefined;
  const id = failure?.requestId;
  const reference = isIncidentId(id) && id !== UNAVAILABLE_ERROR_ID ? id : undefined;
  const refusal = { status: 500, body: { code: "AGENT_PLUGIN_PUBLISH_FAILED", error: formatIncidentCopy({ message, reference }) } };
  if (failure) receipts.set(refusal, failure);
  return refusal;
}

/** Consume the producer's receipt once, even when recording yielded no displayable ID. */
export function installErrorAnswer(
  { refusal, answer }: { refusal: AgentPluginInstallRefusal; answer: Response },
  _optional = {},
): Response {
  const failure = receipts.get(refusal);
  if (!failure) return answer;
  receipts.delete(refusal);
  return markRouteErrorAnswer({ answer, failure });
}
