import { expect, it } from 'vitest';
import { createTestSubscriptions } from '../subscriptions.js';
import { paymentView } from '../ops/view.js';
import { createInboxWorker } from '../ingest/worker.js';
import { ingestWorld, SCOPE, PATH, T0, USD } from '../ingest/__tests__/harness.js';

it('projects only settled test payments through the signed inbox, with timed release and expiry', async () => {
  const w = await ingestWorld();
  await w.insertPayment();
  await w.charge();
  const host = {
    scope: SCOPE, receiver: w.receiver, now: w.now,
    plans: [{ id: 'plan', price: USD(10000), periodMs: 100, entitlements: ['articles'] }],
    periods: async () => [{ memberId: 'member', startsAt: T0, enrolledAt: T0, paymentId: 'pay_1', reference: 'order-1', planId: 'plan' }],
    payments: { getPayment: async () => paymentView((await w.read()).payment) },
  };
  expect(() => createTestSubscriptions({ ...host, scope: { ...SCOPE, mode: 'live' } })).toThrow();
  const subscriptions = createTestSubscriptions(host);
  const read = () => subscriptions.access('member', { entitlement: 'articles', delayMs: 5 });
  const { rawBody, headers } = w.fake.server.webhook({ type: 'charge.succeeded', id: 'ch_1', eventId: 'evt' });
  expect((await subscriptions.webhook(PATH, new Uint8Array(), headers)).status).not.toBe(200);
  expect((await subscriptions.webhook(PATH, rawBody, headers)).status).toBe(200);
  expect((await subscriptions.webhook(PATH, rawBody, headers)).body).toMatchObject({ duplicates: 1 });
  expect((await read()).releaseAt).toBeNull();
  await createInboxWorker(w, { alerts: w.alerts }).runOnce({ limit: 5 });
  expect(await read()).toEqual({ allowed: false, releaseAt: T0 + 5 });
  w.clock.now += 5;
  expect((await read()).allowed).toBe(true);
  expect((await subscriptions.access('other', { entitlement: 'articles' })).allowed).toBe(false);
  // Deliver an earlier pending observation after the successful capture.
  w.hooks.mutate = fact => fact.evidence ? {
    ...fact, occurredAt: T0 - 1, evidence: { ...fact.evidence, status: 'pending' },
  } : fact;
  const stale = w.fake.server.webhook({ type: 'charge.succeeded', id: 'ch_1', eventId: 'earlier' });
  await subscriptions.webhook(PATH, stale.rawBody, stale.headers);
  await createInboxWorker(w, { alerts: w.alerts }).runOnce({ limit: 5 });
  expect((await read()).allowed).toBe(true);
  w.clock.now += 95;
  expect((await read()).allowed).toBe(false);
});
