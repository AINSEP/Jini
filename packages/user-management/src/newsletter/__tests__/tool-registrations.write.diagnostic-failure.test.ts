import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
/**
 * @file Fault injection for the resend acknowledgement's log path: the incident recorder is
 * replaced by one that throws, to prove a diagnostics failure can neither break the
 * constant acknowledgement nor leak the raw error into the log.
 */
import { afterEach, expect, it, vi } from "vitest";
import { resendPendingSubscriptionConfirmation } from "../tool-registrations.write.js";
import { newsletterHarness, subscriptionRow } from "./tool-registrations.harness.js";

afterEach(() => { vi.restoreAllMocks(); });

function failingResend() {
  const { deps } = newsletterHarness({ subscriptions: [subscriptionRow("s1", { status: "pending" })] });
  deps.newsletterSubscriberDirectory = { getContact: async ({ subscriberId }) => ({ subscriberId, workspaceId: "ws-1", email: "person-s1@example.test", emailDeliverable: true }), getContacts: async () => [] };
  const failure = new Error("smtp refused person-s1@example.test");
  deps.buildConfirmationDeps = () => { throw failure; };
  return { deps, failure };
}


it.each([false, true])("acknowledges a failed resend even when the incident recorder throws (%s)", async broken => {
  const { deps, failure } = failingResend();
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const record = vi.fn((): ReturnType<ErrorReporter["record"]> => {
    if (broken) throw new Error("recorder unavailable");
    return { errorId: "ERR-1111-2222-3333-4444" } as ReturnType<ErrorReporter["record"]>;
  });
  deps.reporter = { record };
  expect(await resendPendingSubscriptionConfirmation({ deps, subscriptionId: "s1", signal: new AbortController().signal })).toEqual({ delivered: true, mailDeliveryAvailable: true });
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ error: failure }));
  // A recorder that throws yields no incident, so the copy carries no id at all, never a placeholder.
  const suffix = broken ? "" : " (error ERR-1111-2222-3333-4444)";
  expect(log.mock.calls).toEqual([[`[newsletter] Could not process the confirmation request. Check mail configuration.${suffix}`]]);
  expect(JSON.stringify(log.mock.calls)).not.toContain("ERR-0000");
});
