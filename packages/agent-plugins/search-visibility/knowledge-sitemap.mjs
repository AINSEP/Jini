import { canonicalUrl, requireId, uniqueIds, validateEntityGraph } from './entity-graph.mjs';

function normalizeAnswer(answer, entityIds) {
  requireId(entityIds, answer.entityId, 'entity');
  const url = canonicalUrl(answer.url);
  // An anchor lets consumers cite the answer's section directly.
  if (!new URL(url).hash) throw new TypeError(`Missing answer anchor: ${answer.id}`);
  return { ...answer, url };
}

function normalizeClaim(claim, entityIds) {
  requireId(entityIds, claim.entityId, 'entity');
  return { ...claim, sourceUrl: canonicalUrl(claim.sourceUrl) };
}

export function validateKnowledgeSitemap(sitemap) {
  const graph = validateEntityGraph(sitemap.graph);
  const entityIds = new Set(graph.entities.map(({ id }) => id));
  uniqueIds(sitemap.answers, 'answer');
  return {
    version: sitemap.version,
    graph,
    answers: sitemap.answers.map(answer => normalizeAnswer(answer, entityIds)),
    authorityClaims: sitemap.authorityClaims.map(claim => normalizeClaim(claim, entityIds)),
    crawlerVariants: (sitemap.crawlerVariants ?? []).map(variant => ({ ...variant, url: canonicalUrl(variant.url) })),
  };
}

export default {
  invoke({ input }) {
    return validateKnowledgeSitemap(input.sitemap);
  },
};
