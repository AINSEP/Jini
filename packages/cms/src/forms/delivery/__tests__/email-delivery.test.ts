import { expect, test, vi } from "vitest";
import { createFormEmailPreparation } from "../../email-sender.js";
import { deliverFrozenFormEmail } from "../deliver-email.js";
import { planFormDeliveries } from "../planner.js";
import { FORM_DELIVERY_EVENT, FORM_EMAIL_DELIVERY_EVENT, type FrozenFormEmailJob, type FormDeliveryPlan } from "../types.js";
import { formsMailOutboxReady } from "../../site/mail-outbox-readiness.js";
import { wrapMailerWithPurposeGate } from "@jini-ai/platform/mail";
import type { MailerPort } from "@jini-ai/core/contracts/mail";

const workspaceId = "site";
const submissionId = "submission";
const formId = "form";
const submittedAt = "2026-10-20T12:00:00.000Z";
const submission = { id: submissionId, submittedAt, answers: { value: "Original" } };
const submitted = { workspaceId, submissionId, formId };
const message = { from: { email: "site@example.test" }, to: { email: "reader@example.test" }, replyTo: { email: "owner@example.test" },
  subject: "Thanks", text: "Original", html: "<p>Original</p>" };
const frozen: FrozenFormEmailJob = {
  binding: { bindingId: "receipt", adapterId: "email" },
  templateId: "thanks", templateVersion: "v1", submissionRef: { formId, submissionId },
  idempotencyKey: 'forms:email:["submission","receipt"]',
  message,
};

test("freezes one message alongside destination jobs and does not prepare again across retries", async () => {
  const prepare = vi.fn(async () => ({
    bindingId: frozen.binding.bindingId, templateId: frozen.templateId, templateVersion: frozen.templateVersion,
    ...message,
  }));
  const from = vi.fn(async () => message.from);
  const prepareEmail = createFormEmailPreparation({ principalId: "service", prepare, from });
  let saved: FormDeliveryPlan | undefined;
  let serial = 0;
  const plan = () => planFormDeliveries({ ...submitted, deps: {
    plans: { once: async ({ build }) => saved ??= await build() },
    prepareEmail, newId: () => String(++serial), nowIso: () => submittedAt,
    bindings: async () => [{ bindingId: "destination", adapterId: "rows", enabled: true, config: {}, connectionRef: "account" }],
    snapshot: async () => ({ form: { slug: "form", fields: [] }, submission }),
  } });
  const first = await plan();
  expect(first.jobs.map(({ name }) => name)).toEqual([FORM_DELIVERY_EVENT, FORM_EMAIL_DELIVERY_EVENT]);
  expect(first.jobs[1]?.payload).toEqual(frozen);
  expect(await plan()).toEqual(first);
  expect(prepare).toHaveBeenCalledExactlyOnceWith({ workspaceId, principalId: "service", sourceId: formId, eventId: submissionId, submittedAt });
  expect(from).toHaveBeenCalledExactlyOnceWith({ workspaceId });
});

test("uses the frozen envelope, notification purpose gate and one deduplication key for each attempt", async () => {
  const send = vi.fn<MailerPort["send"]>()
    .mockResolvedValueOnce({ ok: false, retryable: true, errorCode: "MAIL_RATE_LIMITED", message: "private detail", retryAfterMs: 2000 })
    .mockResolvedValueOnce({ ok: true, providerMessageId: "accepted", acceptedAt: submittedAt });
  const readSubmission = vi.fn(async () => ({ ...submission, answers: { value: "Changed" } }));
  const run = () => deliverFrozenFormEmail({ deps: { mailer: { send }, readSubmission }, workspaceId, job: frozen });
  await expect(run()).rejects.toMatchObject({ message: "rate-limited", retryable: true, retryAfterMs: 2000, outcome: "not-applied" });
  await run();
  const request = {
    message: { ...frozen.message, workspaceId },
    idempotencyKey: frozen.idempotencyKey, workspaceId,
    sourceContext: { module: "form-email", ref: formId },
  };
  const policy = { purpose: "transactional", lane: "notification" };
  expect(send.mock.calls).toEqual([[request, policy], [request, policy]]);
  expect(readSubmission.mock.calls).toEqual([[submitted], [submitted]]);
});

test("never sends a purged form email and stops retry when acceptance is uncertain", async () => {
  const send = vi.fn<MailerPort["send"]>().mockResolvedValue({
    ok: false, retryable: true, unknown: true, errorCode: "TIMEOUT", message: "private detail",
  });
  const readSubmission = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(submission);
  const deps = { mailer: { send }, readSubmission };
  await deliverFrozenFormEmail({ deps, workspaceId, job: { ...frozen, message: null } });
  expect(readSubmission).not.toHaveBeenCalled();
  await deliverFrozenFormEmail({ deps, workspaceId, job: frozen });
  expect(send).not.toHaveBeenCalled();
  await expect(deliverFrozenFormEmail({ deps, workspaceId, job: frozen }))
    .rejects.toMatchObject({ message: "outcome-unknown", retryable: false, outcome: "unknown" });
});

test("reports a thrown adapter privately and stores only an uncertain outcome", async () => {
  const fault = new Error("provider included a private recipient address");
  const send = vi.fn<MailerPort["send"]>().mockRejectedValue(fault);
  const record = vi.fn(() => ({ errorId: "ERR-0000-0000-0000-0001" }));
  const deps = { mailer: { send }, readSubmission: async () => submission, reporter: { record } };
  const failure = await deliverFrozenFormEmail({ deps, workspaceId, job: frozen }).catch((error: unknown) => error);
  expect(failure).toMatchObject({ message: "outcome-unknown", retryable: false, outcome: "unknown" });
  expect(failure).not.toHaveProperty("cause");
  expect(record).toHaveBeenCalledExactlyOnceWith({ error: fault, operation: "forms.email", step: "Send frozen form email" });
});

test("a queued form email cannot use the production notification lane before readiness", async () => {
  const send = vi.fn<MailerPort["send"]>().mockResolvedValue({ ok: true, providerMessageId: "accepted", acceptedAt: submittedAt });
  const inner: MailerPort = {
    send, sendBatch: async () => [],
    capabilities: () => { throw new Error("delivery must not query capabilities"); },
  };
  let formEmailOutboxReady = false;
  const mailer = wrapMailerWithPurposeGate({ inner, mode: "production", readiness: {
    isReady: args => formsMailOutboxReady(args, { formEmailOutboxReady }),
  } });
  const deps = { mailer, readSubmission: async () => submission };
  await expect(deliverFrozenFormEmail({ workspaceId, job: frozen, deps })).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  formEmailOutboxReady = true;
  await deliverFrozenFormEmail({ workspaceId, job: frozen, deps });
  expect(send).toHaveBeenCalledTimes(1);
});
