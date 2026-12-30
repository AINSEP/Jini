import { createApprovalHandler, type ApprovalAnswer } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { HumanConfirmSpec } from "@jini-ai/core/contracts/site/human-confirm";
import type { MailDeliveryToolCollaborators } from "../mail/status/delivery-tool-registrations.js";

/** A host approval port on the core approval lifecycle; `answer` stands in for the person. */
export function approvalCard(optional: { answer?: () => Promise<ApprovalAnswer> } = {}) {
  const cards: HumanConfirmSpec[] = [];
  const answer = optional.answer ?? (async (): Promise<ApprovalAnswer> => ({ confirmed: true }));
  const approvalToolHandler: MailDeliveryToolCollaborators["approvalToolHandler"] = ({ prepare, describe, run }, { flag = "confirmed", ask } = {}) =>
    createApprovalHandler({
      prepare, run,
      describe: async ({ ctx, prepared }) => ({ ask: ask?.({ prepared }) ?? true, description: await describe({ ctx, prepared }) }),
      askHuman: async ({ description }) => { cards.push(description); return answer(); },
      notConfirmed: ({ reason }) => ({ [flag]: false, cancelled: reason === "declined", ...(reason === "declined" ? {} : { reason }) }),
    });
  const surfaces = { surfaceExchanges: {} } as unknown as AssistantSurfaceDeps;
  return { approvalToolHandler, surfaces, cards };
}

/** An answer the test releases by hand, to observe what happens while the card is still open. */
export function heldAnswer() {
  let release!: (answer: ApprovalAnswer) => void;
  const answered = new Promise<ApprovalAnswer>(resolve => { release = resolve; });
  return { answer: () => answered, approve: () => release({ confirmed: true }), decline: () => release({ confirmed: false, reason: "declined" }) };
}
