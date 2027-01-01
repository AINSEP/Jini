import { moneyProblem, type Money } from '../money/money.js';
import type { PaymentsPort, PaymentView } from './contract/payments-port.js';
import { sameScope, scopeProblem, type PaymentScope } from './contract/scope.js';
import type { WebhookPath, WebhookReceiver } from './ingest/receive.js';

export interface SubscriptionPlan {
  id: string;
  price: Money;
  periodMs: number;
  entitlements: readonly string[];
}

/** Trusted checkout record. Each renewal has a distinct payment and reference. */
export interface SubscriptionPeriod {
  memberId: string;
  paymentId: string;
  reference: string;
  planId: string;
  enrolledAt: number;
  startsAt: number;
  canceledAt?: number;
}

export interface SubscriptionContentRule {
  entitlement: string;
  releaseAt?: number;
  delayMs?: number;
}

interface SubscriptionHost {
  scope: PaymentScope;
  payments: Pick<PaymentsPort, 'getPayment'>;
  receiver: WebhookReceiver;
  plans: readonly SubscriptionPlan[];
  periods(memberId: string): Promise<readonly SubscriptionPeriod[]>;
  now(): number;
}

function settled(payment: PaymentView, price: Money) {
  if (payment.status !== 'succeeded' || payment.captured.currency !== price.currency ||
      payment.captured.minorUnits !== price.minorUnits) return false;
  return payment.refunded.minorUnits === 0 &&
    payment.refundHeld.minorUnits === 0 && payment.disputed.minorUnits === 0;
}

function periodActive(period: SubscriptionPeriod, plan: SubscriptionPlan, now: number) {
  const end = Math.min(period.startsAt + plan.periodMs, period.canceledAt ?? Infinity);
  return period.enrolledAt <= period.startsAt && period.startsAt <= now && now < end;
}

function catalog(plans: readonly SubscriptionPlan[]) {
  const result = new Map<string, SubscriptionPlan>();
  for (const plan of plans) {
    if (!plan.id || result.has(plan.id) || moneyProblem({ money: plan.price })) throw new Error('Invalid plan');
    if (!Number.isSafeInteger(plan.periodMs) || plan.periodMs <= 0) throw new Error('Invalid period');
    result.set(plan.id, structuredClone(plan));
  }
  return result;
}

/** The commerce inbox worker owns ordering and deduplication. Re-read its projection on every decision. */
export function createTestSubscriptions(host: SubscriptionHost) {
  const scope = { ...host.scope };
  if (scope.mode !== 'test' || scopeProblem({ scope })) throw new Error('Expected test payment scope');
  const plans = catalog(host.plans);

  async function paid(period: SubscriptionPeriod, price: Money) {
    const payment = await host.payments.getPayment({ scope, paymentId: period.paymentId });
    if (!payment || payment.id !== period.paymentId) return false;
    return sameScope({ a: scope, b: payment.scope }) && payment.reference === period.reference && settled(payment, price);
  }

  function releaseDate(period: SubscriptionPeriod, rule: SubscriptionContentRule) {
    return Math.max(rule.releaseAt ?? period.enrolledAt, period.enrolledAt + (rule.delayMs ?? 0));
  }

  async function access(memberId: string, rule: SubscriptionContentRule) {
    const now = host.now();
    let releaseAt = Infinity;
    for (const period of await host.periods(memberId)) {
      const plan = plans.get(period.planId);
      if (period.memberId !== memberId || !plan?.entitlements.includes(rule.entitlement)) continue;
      if (periodActive(period, plan, now) && await paid(period, plan.price)) {
        releaseAt = Math.min(releaseAt, releaseDate(period, rule));
      }
    }
    return { allowed: Number.isFinite(releaseAt) && now >= releaseAt, releaseAt: Number.isFinite(releaseAt) ? releaseAt : null };
  }

  async function webhook(path: WebhookPath, rawBody: Uint8Array, headers: Readonly<Record<string, string>>) {
    const resolved = await host.receiver.resolveEndpoint({ path });
    if (!resolved.ok) return resolved.response;
    if (!sameScope({ a: scope, b: resolved.endpoint.scope })) throw new Error('Wrong subscription scope');
    return host.receiver.receive({ endpoint: resolved.endpoint, rawBody, headers });
  }
  return { access, webhook };
}
