/**
 * Real confirmation failures must preserve the constant acknowledgement and redacted diagnostics.
 * The concrete core describer owns unreadable-error handling; no module replacement is needed.
 */
import { afterEach, expect, it, vi } from "vitest";
import { resendPendingSubscriptionConfirmation } from "../tool-registrations.write.js";
import { newsletterHarness, subscriptionRow } from "./tool-registrations.harness.js";

const privateDetail = "smtp refused person-s1@example.test token=confirmation-secret https://mail.example.test/private";
const logMessage = "[newsletter] confirmation request could not be processed; inspect mail configuration";

afterEach(() => { vi.restoreAllMocks(); });

async function failingResend({ failure }: { failure: unknown }, _optional: Record<string, never> = {}) {
  const { deps } = newsletterHarness({ subscriptions: [subscriptionRow("s1", { status: "pending" })] });
  deps.newsletterSubscriberDirectory = { getContact: async ({ subscriberId }) => ({ subscriberId, workspaceId: "ws-1", email: "person-s1@example.test", emailDeliverable: true }), getContacts: async () => [] };
  const buildConfirmationDeps = vi.fn(() => { throw failure; });
  deps.buildConfirmationDeps = buildConfirmationDeps;
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const result = await resendPendingSubscriptionConfirmation({ deps, subscriptionId: "s1", signal: new AbortController().signal });
  expect(buildConfirmationDeps).toHaveBeenCalledExactlyOnceWith({ deps });
  expect(result).toEqual({ delivered: true, mailDeliveryAvailable: true });
  expect(log).toHaveBeenCalledTimes(1);
  return log;
}

it("an uninspectable confirmation error still acknowledges and logs only the fixed placeholder", async () => {
  // Revocation makes instanceof itself throw, exercising the real describer's fallback.
  const { proxy, revoke } = Proxy.revocable(new Error(privateDetail), {});
  revoke();
  const log = await failingResend({ failure: proxy });
  expect(log).toHaveBeenCalledWith(logMessage, "[diagnostic unavailable]");
});

it("a working describer's text replaces the placeholder without exposing confirmation details", async () => {
  const log = await failingResend({ failure: new Error(privateDetail) });
  expect(log).toHaveBeenCalledWith(logMessage, "Error");
  const logged = log.mock.calls[0]?.[1];
  expect(typeof logged).toBe("string");
  expect(logged).not.toBe("[diagnostic unavailable]");
  expect(logged).not.toContain("person-s1@example.test");
  expect(logged).not.toContain("confirmation-secret");
  expect(logged).not.toContain("https://mail.example.test/private");
});

it("unreadable confirmation error fields preserve acknowledgement and redact the diagnostic", async () => {
  const failure = new RangeError(privateDetail);
  Object.defineProperties(failure, {
    code: { get() { throw new Error(privateDetail); } },
    cause: { get() { throw new Error(privateDetail); } },
  });
  const log = await failingResend({ failure });
  expect(log).toHaveBeenCalledWith(logMessage, "RangeError cause=[diagnostic unavailable]");
});

it("an uninspectable confirmation cause preserves the safe outer error label", async () => {
  const { proxy, revoke } = Proxy.revocable(new Error(privateDetail), {});
  revoke();
  const log = await failingResend({ failure: new TypeError(privateDetail, { cause: proxy }) });
  expect(log).toHaveBeenCalledWith(logMessage, "TypeError cause=[diagnostic unavailable]");
});
