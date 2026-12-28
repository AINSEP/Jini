import { canonicalUrl } from './entity-graph.mjs';

function readTopology(urls) {
  const paths = new Set();
  const hostname = new URL(canonicalUrl(urls[0])).hostname;
  for (const value of urls) {
    const url = new URL(canonicalUrl(value));
    // Keep each snapshot attributable to one host.
    if (url.hostname !== hostname) throw new TypeError('Expected one hostname per sitemap snapshot');
    const path = url.pathname.replace(/\/+$/, '');
    // A shared home page is expected across unrelated sites.
    if (path) paths.add(path);
  }
  return { hostname, paths };
}

export function compareSitemapTopology({
  referenceUrls, comparisonUrls, minSharedPaths = 10, minReferenceCoverage = 0.8,
}) {
  const reference = readTopology(referenceUrls);
  const comparison = readTopology(comparisonUrls);
  // Cross-domain overlap is the signal this comparison measures.
  if (reference.hostname === comparison.hostname) throw new TypeError('Expected different sitemap hostnames');
  const sharedPaths = [...reference.paths].filter(path => comparison.paths.has(path)).sort();
  const referenceCoverage = sharedPaths.length / (reference.paths.size || 1);
  return {
    referenceHostname: reference.hostname,
    comparisonHostname: comparison.hostname,
    referencePathCount: reference.paths.size,
    comparisonPathCount: comparison.paths.size,
    sharedPathCount: sharedPaths.length,
    sharedPaths: sharedPaths.slice(0, 100),
    referenceCoverage,
    comparisonCoverage: sharedPaths.length / (comparison.paths.size || 1),
    reviewSuggested: sharedPaths.length >= minSharedPaths && referenceCoverage >= minReferenceCoverage,
  };
}

export default { invoke: ({ input }) => compareSitemapTopology(input) };
