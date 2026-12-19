import type { CatalogBuilderArgs } from './ports.js';
import { buildToolCatalogQuery, toolSearchAliasTargets } from './query.js';

interface FindabilityMiss {
  readonly id: string;
  readonly query: string;
  readonly topHits: readonly string[];
}

interface FindabilityReport {
  readonly queriesChecked: number;
  readonly misses: readonly FindabilityMiss[];
  readonly confusablePairs: readonly (readonly [string, string])[];
}

/** Seed the host's catalog once and check each declared example request through public search. */
export function checkToolCatalogFindability(required: CatalogBuilderArgs): FindabilityReport {
  const descriptors = [...required.source.list()];
  const catalog = buildToolCatalogQuery({ ...required, source: { list: () => descriptors } });
  const aliases = toolSearchAliasTargets(descriptors);
  const cases = descriptors.flatMap(({ id, metadata }) =>
    (metadata?.search?.queries ?? []).map(query => ({
      id: aliases.get(id) ?? id, query, topHits: catalog.search({ query }, { limit: 3 }).map(hit => hit.id),
    })));
  return {
    queriesChecked: cases.length,
    misses: cases.filter(({ id, topHits }) => !topHits.includes(id)),
    confusablePairs: findConfusablePairs(cases),
  };
}

function findConfusablePairs(cases: readonly FindabilityMiss[]): (readonly [string, string])[] {
  const winners = new Map<string, Set<string>>();
  for (const { id, topHits: [winner] } of cases) {
    // Only another tool winning the query contributes a confusion edge.
    if (winner === undefined || winner === id) continue;
    const others = winners.get(id) ?? new Set<string>();
    others.add(winner);
    winners.set(id, others);
  }
  return [...winners].flatMap(([id, others]) =>
    // Emit a reciprocal pair once, independent of tool registration order.
    [...others].filter(other => id < other && winners.get(other)?.has(id)).sort()
      .map(other => [id, other] as const))
    .sort(([a], [b]) => a.localeCompare(b));
}

/** Fail CI on top-three misses and return reciprocal first-place confusions for optional reporting. */
export function assertToolCatalogFindability(required: CatalogBuilderArgs): FindabilityReport {
  const report = checkToolCatalogFindability(required);
  // Confusable pairs inform rewrites even when both tools still satisfy the top-three gate.
  if (report.misses.length === 0) return report;
  const misses = report.misses.map(({ id, query, topHits }) =>
    `${id} for ${JSON.stringify(query)}: ${topHits.join(', ') || '(no hits)'}`);
  const pairs = report.confusablePairs.map(([a, b]) => `${a} / ${b}`);
  throw new Error([
    'Tools outside the top three for their own search queries:',
    ...misses,
    'Confusable pairs (reciprocal first-place hits):',
    ...pairs,
  ].join('\n'));
}
