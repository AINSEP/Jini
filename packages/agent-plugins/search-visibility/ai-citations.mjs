import { canonicalUrl } from './entity-graph.mjs';

function localPage(source, hostname) {
  const url = new URL(canonicalUrl(source));
  // Only count the requested host, while grouping answer anchors under their page.
  if (url.hostname !== hostname) return null;
  url.hash = '';
  return url.href;
}

function readObservations(snapshot, hostname) {
  const runs = new Map();
  for (const { engine, query, sources } of snapshot.observations) {
    const key = JSON.stringify([engine, query]);
    // Each query needs one outcome per snapshot to make changes unambiguous.
    if (runs.has(key)) throw new TypeError('Duplicate engine and query in citation snapshot');
    const pages = new Set(sources.map(source => localPage(source, hostname)).filter(Boolean));
    runs.set(key, { engine, query, pages });
  }
  return runs;
}

function summarizePages(runs) {
  const pages = new Map();
  for (const { engine, pages: citedPages } of runs.values()) {
    for (const url of citedPages) {
      const counts = pages.get(url) ?? new Map();
      counts.set(engine, (counts.get(engine) ?? 0) + 1);
      pages.set(url, counts);
    }
  }
  return [...pages].sort(([left], [right]) => left.localeCompare(right)).map(([url, counts]) => ({
    url, byEngine: [...counts].map(([engine, count]) => ({ engine, count })),
  }));
}

function changesBetween(previous, current) {
  const changes = [];
  let comparableQueries = 0;
  for (const [key, { engine, query, pages }] of current) {
    const before = previous.get(key);
    // A query absent from one snapshot provides no evidence of change.
    if (!before) continue;
    comparableQueries++;
    const gained = [...pages].filter(url => !before.pages.has(url)).sort();
    const lost = [...before.pages].filter(url => !pages.has(url)).sort();
    // Emit alerts only for actual changes in the observed page set.
    if (gained.length || lost.length) changes.push({ engine, query, gained, lost });
  }
  return { comparableQueries, changes };
}

export function reportCitations({ siteUrl, current, baseline }) {
  // Comparing in reverse chronological order would invert gains and losses.
  if (baseline && Date.parse(baseline.observedAt) >= Date.parse(current.observedAt)) {
    throw new TypeError('Citation baseline must precede the current snapshot');
  }
  const hostname = new URL(canonicalUrl(siteUrl)).hostname;
  const runs = readObservations(current, hostname);
  const prior = baseline ? readObservations(baseline, hostname) : new Map();
  return {
    hostname, observedAt: current.observedAt, baselineAt: baseline?.observedAt ?? null,
    observedQueries: runs.size, pages: summarizePages(runs), ...changesBetween(prior, runs),
  };
}

export default { invoke: ({ input }) => reportCitations(input) };
