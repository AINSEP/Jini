import { useMemo } from "react";
import type { formatUserFacingError as coreFormatUserFacingError } from "@jini-ai/core";
import { ErrorNotice, type ExtEventRenderProps, type KitChatTranslator } from "../../../react/kit.js";
import type { useAgentFailureCard } from "./AgentFailureCard.hooks.js";

/** Product copy the host supplies: its secret-redaction patterns for the formatted failure. */
export type AgentFailureRedactionOptions = Parameters<typeof coreFormatUserFacingError>[1];

function withFailureTime({ options = {}, time }: { options: AgentFailureRedactionOptions; time: string | undefined }) {
  const rest = { ...options };
  // The host's own time never applies: only the failure's saved time may be shown.
  delete rest.time;
  return time === undefined ? rest : { ...rest, time };
}

export function AgentFailureCard({ useTHook, useAgentFailureCardHook, formatUserFacingError, redactionOptions, ...props }: (ExtEventRenderProps) & {
  /** The host's chat translator hook (the kit chat `useT`); also handed to the failure hook. */
  useTHook: () => KitChatTranslator;
  useAgentFailureCardHook: typeof useAgentFailureCard;
  /** The host's failure formatter (core's `formatUserFacingError`): redacts with `redactionOptions`. */
  formatUserFacingError: typeof coreFormatUserFacingError;
  redactionOptions: AgentFailureRedactionOptions; }) {
  const t = useTHook();
  const failure = useAgentFailureCardHook({ ...props, useTHook }, {});
  // The failure's own saved time or none: a host-supplied time here would be the time of rendering.
  const formatted = useMemo(() => failure ? formatUserFacingError({ message: failure.reason,
    action: failure.hint ?? t("Review the saved work above before sending another message. Copy details and report this problem."),
    step: failure.agentId ? `assistant answer (${failure.agentId})` : "assistant answer", cause: failure.details }, withFailureTime({ options: redactionOptions, time: failure.time })) : null, [failure?.time, failure?.reason, failure?.hint, failure?.agentId, failure?.details, t, formatUserFacingError, redactionOptions]);
  if (!failure || !formatted) return null;
  return (
    <div className="jini-agent-failure jini-message-error">
      <ErrorNotice failure={formatted} t={t} className="jini-notice jini-notice-error" role="status" />
      {failure.switchAgent ? <button type="button" className="jini-agent-failure__switch jini-chat-recovery-action" onClick={failure.switchAgent}>{failure.switchLabel}</button> : null}
    </div>
  );
}
