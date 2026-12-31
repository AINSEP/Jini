import { createHash } from "node:crypto";
import { exponentialBackoffMs } from "@jini-ai/core/primitives";
import { Webhook, WebhookVerificationError } from "standardwebhooks";

type Delivery = { rawBody: Uint8Array; headers: Readonly<Record<string, string>> };
type Event = { readonly providerEventId: string };

/** Verify exact bytes with timing-safe comparison and a bounded timestamp window before decoding. */
export type IncomingVerifier<Fact extends Event, Failure> = (input: Delivery) => Promise<
  { ok: true; facts: readonly Fact[] } | { ok: false; response: Failure }
>;

/** Bind to one source. Enforce uniqueness by providerEventId atomically, including concurrent deliveries. */
export interface IncomingInbox<Fact extends Event, Tx> {
  transaction<T>(write: (tx: Tx) => Promise<T>): Promise<T>;
  insertOnce(input: { tx: Tx; fact: Fact; bodySha256: string }): Promise<boolean>;
}

/** Verify before opening the inbox. A false insert means the event was already recorded. */
export async function receiveIncomingEvents<Fact extends Event, Failure, Tx>({
  delivery, verify, inbox,
}: { delivery: Delivery; verify: IncomingVerifier<Fact, Failure>; inbox: IncomingInbox<Fact, Tx> }) {
  const verified = await verify(delivery);
  if (!verified.ok) return verified;
  const { facts } = verified;
  if (!facts.length) return { ok: true, received: 0, duplicates: 0, ignored: true } as const;
  if (facts.some(fact => typeof fact?.providerEventId !== "string" || !fact.providerEventId)) {
    throw new TypeError("Verified event needs a provider event ID");
  }
  const bodySha256 = createHash("sha256").update(delivery.rawBody).digest("hex");
  const received = await inbox.transaction(async tx => {
    let count = 0;
    for (const fact of facts) {
      if (await inbox.insertOnce({ tx, fact, bodySha256 })) count++;
    }
    return count;
  });
  return { ok: true, received, duplicates: facts.length - received, ignored: false } as const;
}

/** Standard Webhooks v1. The library checks signatures over raw bytes and a five-minute clock window. */
export function standardWebhookVerifier({ secret }: { secret: string }): IncomingVerifier<
  { providerEventId: string; payload: unknown }, "rejected"
> {
  const webhook = new Webhook(secret);
  return async ({ rawBody, headers }) => {
    const normalized = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
    try {
      const payload = webhook.verify(rawBody, normalized);
      return { ok: true, facts: [{ providerEventId: normalized["webhook-id"]!, payload }] };
    } catch (error) {
      if (!(error instanceof WebhookVerificationError || error instanceof SyntaxError)) throw error;
      return { ok: false, response: "rejected" };
    }
  };
}

type RetryOptions = { maxAttempts?: number; backoff?: (attempt: number) => number };
/** 30 s, doubling, capped at one hour. */
const defaultBackoff = (attempt: number): number => exponentialBackoffMs({ baseMs: 30_000, step: attempt - 1 }, { maxMs: 3_600_000 });

/** Decide the next write inside the host's transaction. Attempts counts previous failures. */
export function incomingRetry({ attempts, now, error }: {
  attempts: number; now: () => number; error: string;
}, { maxAttempts = 8, backoff = defaultBackoff }: RetryOptions = {}) {
  const attempt = attempts + 1;
  if (attempt >= maxAttempts) return { state: "dead", error: `${error} (gave up after ${attempt} attempts)` } as const;
  return { state: "parked", error, nextAttemptAt: now() + backoff(attempt) } as const;
}

/** Keep application and settlement atomic. Recovery starts only after the transaction rolls back. */
export async function runIncomingTransaction<Tx, Verdict, Result>({ transaction, apply, settle, recover }: {
  transaction: (write: (tx: Tx) => Promise<Result>) => Promise<Result>;
  apply: (tx: Tx) => Promise<Verdict>;
  settle: (tx: Tx, verdict: Verdict) => Promise<Result>;
  recover: (error: unknown) => Promise<Result>;
}): Promise<Result> {
  try {
    return await transaction(async tx => settle(tx, await apply(tx)));
  } catch (error) {
    return recover(error);
  }
}

/** Process one due row. Apply and acknowledge in one transaction. A failure rolls back before retry. */
export async function applyIncomingEvent<Row extends { attempts: number }, Tx>({
  row, transaction, apply, acknowledge, failed, now,
}: {
  row: Row;
  transaction: (write: (tx: Tx) => Promise<void>) => Promise<void>;
  apply: (row: Row, tx: Tx) => Promise<void>;
  acknowledge: (row: Row, tx: Tx) => Promise<void>;
  failed: (row: Row, decision: ReturnType<typeof incomingRetry>) => Promise<void>;
  now: () => number;
}, options: RetryOptions = {}): Promise<"applied" | "parked" | "dead"> {
  let state: "applied" | "parked" | "dead" = "applied";
  await runIncomingTransaction<Tx, void, void>({
    transaction,
    apply: tx => apply(row, tx),
    settle: tx => acknowledge(row, tx),
    recover: async () => {
      const decision = incomingRetry({ attempts: row.attempts, now, error: "event application failed" }, options);
      await failed(row, decision);
      state = decision.state;
    },
  });
  return state;
}
