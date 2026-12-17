/**
 * Runs engines over loaded apps and aggregates the metrics. Index build time is measured per app
 * around `engine.create(catalog)`; query latency around each `search` call, one call per query,
 * after one untimed warm-up call per app.
 */
import { performance } from 'node:perf_hooks';
import { byKind, coverage, groupBy, percentile, summarize, toolWords, type MetricSummary, type QueryOutcome } from './metrics.js';
import { QUERY_KINDS, type EvalApp, type EvalEngine } from './types.js';

export interface EngineReport {
  readonly engine: string;
  readonly buildMs: Readonly<Record<string, number>>;
  readonly p50LatencyMs: number;
  readonly p95LatencyMs: number;
  readonly overall: MetricSummary;
  readonly byKind: Readonly<Record<string, MetricSummary>>;
  readonly byApp: Readonly<Record<string, { readonly overall: MetricSummary; readonly byKind: Readonly<Record<string, MetricSummary>> }>>;
  readonly queries: readonly {
    readonly app: string; readonly query: string; readonly kind: string;
    readonly top5: readonly string[]; readonly firstRelevantRank: number | null; readonly latencyMs: number;
  }[];
}

export interface EvaluateOptions {
  /** Unsupported-query false positive: top hit covers at least this share of the query terms. */
  readonly fpThreshold: number;
  /** Hits requested per query; MRR looks at the first 10. */
  readonly limit: number;
}

async function runApp(engine: EvalEngine, app: EvalApp, options: EvaluateOptions) {
  const startBuild = performance.now();
  const index = await engine.create(app.tools);
  const buildMs = performance.now() - startBuild;
  // One untimed query first, so one-time warm-up (JIT, lazy setup) is not billed to the first label.
  if (app.queries[0]) await index.search(app.queries[0].query, options.limit);
  const wordsById = new Map(app.tools.map(tool => [tool.id, toolWords(tool)]));
  const outcomes: QueryOutcome[] = [];
  for (const query of app.queries) {
    const start = performance.now();
    const hits = await index.search(query.query, options.limit);
    const latencyMs = performance.now() - start;
    const rankedIds = hits.map(hit => hit.id);
    const topWords = rankedIds[0] === undefined ? undefined : wordsById.get(rankedIds[0]);
    outcomes.push({ app: app.app, query, rankedIds, latencyMs, topHitCoverage: topWords ? coverage(query.query, topWords) : null });
  }
  return { buildMs, outcomes };
}

function firstRelevantRank(outcome: QueryOutcome): number | null {
  const relevant = new Set([...outcome.query.expected, ...(outcome.query.acceptable ?? [])]);
  const index = outcome.rankedIds.findIndex(id => relevant.has(id));
  return index < 0 ? null : index + 1;
}

export async function evaluateEngine(engine: EvalEngine, apps: readonly EvalApp[], options: EvaluateOptions): Promise<EngineReport> {
  const buildMs: Record<string, number> = {};
  const outcomes: QueryOutcome[] = [];
  for (const app of apps) {
    const result = await runApp(engine, app, options);
    buildMs[app.app] = result.buildMs;
    outcomes.push(...result.outcomes);
  }
  const latencies = outcomes.map(o => o.latencyMs);
  const perApp = groupBy(outcomes, o => o.app);
  return {
    engine: engine.name,
    buildMs,
    p50LatencyMs: percentile(latencies, 50),
    p95LatencyMs: percentile(latencies, 95),
    overall: summarize(outcomes, options),
    byKind: byKind(outcomes, QUERY_KINDS, options),
    byApp: Object.fromEntries([...perApp].map(([app, group]) => [app, { overall: summarize(group, options), byKind: byKind(group, QUERY_KINDS, options) }])),
    queries: outcomes.map(o => ({
      app: o.app, query: o.query.query, kind: o.query.kind,
      top5: o.rankedIds.slice(0, 5), firstRelevantRank: firstRelevantRank(o), latencyMs: o.latencyMs,
    })),
  };
}
