import { createHash } from "node:crypto";
import { Webhook } from "standardwebhooks";
import { expect, it } from "vitest";
import { applyIncomingEvent, receiveIncomingEvents, standardWebhookVerifier, type IncomingInbox } from "../incoming.js";

const secret = "whsec_" + Buffer.alloc(32, 7).toString("base64");
const verify = standardWebhookVerifier({ secret });
const rawBody = Buffer.from('{ "value": 1 }');

function delivery(offset = 0) {
  const date = new Date(Date.now() + offset);
  const signature = new Webhook(secret).sign("evt", date, rawBody);
  return { rawBody, headers: {
    "Webhook-Id": "evt", "Webhook-Timestamp": String(Math.floor(date.getTime() / 1000)),
    "Webhook-Signature": "v1,other " + signature,
  } };
}

function memoryInbox() {
  const events = new Map<string, unknown>();
  const inbox: IncomingInbox<{ providerEventId: string; payload: unknown }, void> = {
    transaction: write => write(),
    async insertOnce({ fact }) {
      if (events.has(fact.providerEventId)) return false;
      events.set(fact.providerEventId, fact.payload);
      return true;
    },
  };
  return { inbox, events };
}

it("records verified data once, including when a later signature matches", async () => {
  const { inbox, events } = memoryInbox();
  const input = { delivery: delivery(), verify, inbox };
  expect(await receiveIncomingEvents(input)).toMatchObject({ received: 1, duplicates: 0 });
  expect(await receiveIncomingEvents(input)).toMatchObject({ received: 0, duplicates: 1 });
  expect(events.get("evt")).toEqual({ value: 1 });
});

it.each([-600_000, 600_000, 0])("rejects stale, future or reserialized deliveries before storage (%i)", async offset => {
  const { inbox, events } = memoryInbox();
  const input = delivery(offset);
  if (!offset) input.rawBody = Buffer.from('{"value":1}');
  expect(await receiveIncomingEvents({ delivery: input, verify, inbox })).toEqual({ ok: false, response: "rejected" });
  expect(events.size).toBe(0);
});

it.each([0, 1, 2])("settles a due event after %i failures", async attempts => {
  const writes: unknown[] = [];
  const result = await applyIncomingEvent({
    row: { attempts }, now: () => 100,
    transaction: async write => write({}),
    apply: async () => { if (attempts) throw new Error("unavailable"); },
    acknowledge: async () => { writes.push("applied"); },
    failed: async (_, decision) => { writes.push(decision); },
  }, { maxAttempts: 3 });
  expect(result).toBe(["applied", "parked", "dead"][attempts]);
  expect(writes).toEqual([["applied", expect.objectContaining({ state: "parked", nextAttemptAt: 60_100 }),
    expect.objectContaining({ state: "dead" })][attempts]]);
});

it("stores the digest of just the bytes passed to the verifier", async () => {
  const bytes = Uint8Array.of(11, 0, 255, 128, 22).subarray(1, 4);
  const { inbox } = memoryInbox();
  const digests: string[] = [];
  await receiveIncomingEvents({
    delivery: { rawBody: bytes, headers: {} },
    verify: async ({ rawBody }) => {
      expect(rawBody).toEqual(bytes);
      return { ok: true, facts: [{ providerEventId: "sample", payload: null }] };
    },
    inbox: { ...inbox, async insertOnce({ bodySha256 }) { digests.push(bodySha256); return true; } },
  });
  expect(digests).toEqual([createHash("sha256").update(bytes).digest("hex")]);
});
