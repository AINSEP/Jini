import { createConsoleLogger } from '@jini-ai/core/primitives';
import type { VisitorAnalyticsDeps } from "./site/contracts.js";
import { createNodeAnalyticsHash } from "./ingest.js";

type Arm = "A" | "B";
type Outcome = "exposure" | "goal" | "guardrail";
type Event = { experiment: string; subject: string; arm: Arm; outcome: Outcome; metric: string };
type Consent<Request> = Pick<VisitorAnalyticsDeps<Request>, "visitorAnalyticsProof" | "visitorAnalyticsDeliveryAllowed">;

async function allowed<Request>(deps: Consent<Request>, request: Request) {
  try {
    const proof = await deps.visitorAnalyticsProof?.({ request });
    return proof && await deps.visitorAnalyticsDeliveryAllowed?.({ proof });
  } catch (error) {
    createConsoleLogger({ prefix: '' }).warn({ message: 'Could not verify experiment consent' }, { error });
    return false;
  }
}

function outcomeCount(count: number, sampleSize: number) {
  return { count, rate: sampleSize ? count / sampleSize : null };
}

function recordOutcome(event: Event, exposed: Set<string>, converted: Set<string>, affected: Map<string, Set<string>>) {
  if (event.outcome === "exposure") exposed.add(event.subject);
  if (!exposed.has(event.subject)) return;
  if (event.outcome === "goal") converted.add(event.subject);
  if (event.outcome === "guardrail") affected.get(event.metric)?.add(event.subject);
}

function summarize(events: readonly Event[], arm: Arm, guardrails: readonly string[]) {
  const exposed = new Set<string>();
  const converted = new Set<string>();
  const affected = new Map(guardrails.map(name => [name, new Set<string>()]));
  for (const event of events) {
    if (event.arm === arm) recordOutcome(event, exposed, converted, affected);
  }
  const count = (subjects: Set<string>) => outcomeCount(subjects.size, exposed.size);
  return { arm, sampleSize: exposed.size, goal: count(converted),
    guardrails: Object.fromEntries(Array.from(affected, ([name, subjects]) => [name, count(subjects)])) };
}

/** One host-installed experiment. Use an opaque visitor key and a site-scoped experiment id.
 * The optional store must return events in append order. Default storage lasts for this instance. */
export function createExperiment<Request>({ id, consent, guardrails, store }: {
  id: string;
  consent: Consent<Request>;
  guardrails: readonly string[];
  store?: { append(event: Event): Promise<void>; list(experiment: string): Promise<readonly Event[]> };
}) {
  const hash = createNodeAnalyticsHash({});
  const local: Event[] = [];
  function assignment(visitorKey: string) {
    const subject = hash.sha256({ parts: [JSON.stringify([id, visitorKey])] });
    const arm: Arm = parseInt(subject.slice(0, 2), 16) < 128 ? "A" : "B";
    return { subject, arm };
  }
  return {
    async assign({ request, visitorKey }: { request: Request; visitorKey: string }) {
      if (!visitorKey || !await allowed(consent, request)) return undefined;
      return assignment(visitorKey).arm;
    },
    async record(input: { request: Request; visitorKey: string } & (
      { outcome: "exposure" | "goal" } | { outcome: "guardrail"; metric: string }
    )) {
      if (!input.visitorKey || !await allowed(consent, input.request)) return false;
      if (input.outcome === "guardrail" && !guardrails.includes(input.metric)) return false;
      const event = { experiment: id, ...assignment(input.visitorKey), outcome: input.outcome,
        metric: input.outcome === "guardrail" ? input.metric : "" };
      if (store) await store.append(event);
      else local.push(event);
      return true;
    },
    async results() {
      const events = store ? (await store.list(id)).filter(event => event.experiment === id) : local;
      return [summarize(events, "A", guardrails), summarize(events, "B", guardrails)];
    },
  };
}
