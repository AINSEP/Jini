import { plainText, publicSearch, tokenSearch } from './providers.mjs';
import { describeSource, domainFilters } from './source.mjs';

function collect(candidates, filters, limit) {
  const seen = new Set();
  const results = [];
  const retrievedAt = new Date().toISOString();
  let size = 0;
  for (const candidate of candidates) {
    const title = plainText(candidate.title, 120);
    const snippet = plainText(candidate.snippet, 240);
    const source = describeSource(candidate.url, snippet, retrievedAt, filters);
    if (!title || !source || seen.has(source.canonicalUrl)) continue;
    const result = { title, url: source.canonicalUrl, snippet, retrievedAt, ...source };
    size += Buffer.byteLength(JSON.stringify(result)) + 1;
    // Bound downstream tool context independently of the provider's response size.
    if (size > 7000) break;
    results.push(result);
    seen.add(source.canonicalUrl);
    if (results.length === limit) break;
  }
  return { results };
}

export default {
  async invoke({ input, capabilities, signal }) {
    const { provider = 'duckduckgo', limit = 5, allowDomains, denyDomains, connectionRef } = input;
    const query = input.query.trim();
    if (!query || query.split(/\s+/u).length > 75) throw new Error('Enter a query of up to 75 words.');
    const filters = domainFilters(allowDomains, denyDomains);
    const count = filters.allow.length || filters.deny.length ? 20 : limit;
    const candidates = provider === 'brave'
      ? await tokenSearch({ capabilities, query, count, connectionRef, signal })
      : await publicSearch({ http: capabilities.http, query, signal });
    return collect(candidates, filters, limit);
  },
};
