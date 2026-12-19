/**
 * Example `--engine-module` for the tool-search benchmark, and its floor: a "ranker" that ignores
 * the query and returns tools in registration order. Any real engine should beat it everywhere
 * except unsupported queries, where returning nothing would be the right answer.
 *
 *   tsx scripts/tool-search-eval/run.ts --engine-module scripts/tool-search-eval/example-engine.mjs
 *
 * An engine is `{ name, create(catalog) => { search(query, limit) => hits | Promise<hits> } }` where a
 * hit is `{ id, score, matchedTerms? }`. Export one engine or an array, as default or as `engines`.
 */
export const engines = [{
  name: 'registration-order-floor',
  create(catalog) {
    return { search: (_query, limit) => catalog.slice(0, limit).map((tool, index) => ({ id: tool.id, score: catalog.length - index })) };
  },
}];
