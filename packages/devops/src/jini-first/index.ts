import { readFileSync } from 'node:fs';

export interface Capability {
  entryPoint: string;
  capability: string;
  keywords: string[];
  wraps: string[];
  importLine: string;
  guardKeywords: string[];
  guardIdentifiers: string[];
}

export function loadCapabilities(): Capability[] {
  return JSON.parse(readFileSync(new URL('../../capabilities.json', import.meta.url), 'utf8')) as Capability[];
}

export function tokens(text: string): string[] {
  return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

export interface CapabilityMatcher {
  search(query: string): Capability[];
  strong(query: string): Capability | undefined;
  dependency(name: string): Capability | undefined;
  entry(specifier: string): Capability | undefined;
}

function frequency(words: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
  return counts;
}

function matchesPhrase(query: string, phrase: string): boolean {
  return query.includes(` ${tokens(phrase).join(' ')} `);
}

export function createCapabilityMatcher(capabilities: Capability[]): CapabilityMatcher {
  const documents = capabilities.map(capability => {
    const words = tokens([capability.capability, ...capability.keywords, ...capability.guardKeywords].join(' '));
    return { capability, length: words.length, counts: frequency(words) };
  });
  const entries = new Map(capabilities.map(capability => [capability.entryPoint, capability]));
  const wrappers = new Map<string, Capability>();
  // Reviewed entries have a specific import for the isolated capability.
  const byIntent = [...capabilities].sort((a, b) => Number(Boolean(b.guardKeywords.length)) - Number(Boolean(a.guardKeywords.length)));
  for (const entry of byIntent) {
    for (const name of entry.wraps) if (!wrappers.has(name)) wrappers.set(name, entry);
  }
  const frequencies = frequency(documents.flatMap(document => [...document.counts.keys()]));
  const average = documents.reduce((total, document) => total + document.length, 0) / documents.length || 1;

  function rank(query: string) {
    const terms = [...new Set(tokens(query))];
    return documents.map(document => {
      const lengthFactor = 1.2 * (0.25 + 0.75 * document.length / average);
      const score = terms.reduce((sum, term) => {
        const count = document.counts.get(term) ?? 0;
        const df = frequencies.get(term) ?? 0;
        const idf = Math.log1p((documents.length - df + 0.5) / (df + 0.5));
        return sum + idf * (count * 2.2) / (count + lengthFactor);
      }, 0);
      return { capability: document.capability, score };
    }).filter(result => result.score > 0).sort((a, b) => b.score - a.score);
  }

  return {
    search: query => rank(query).slice(0, 5).map(result => result.capability),
    strong(query) {
      const normalized = ` ${tokens(query).join(' ')} `;
      // A reviewed phrase supplies intent. Generic words like “model” and “history”
      // occur throughout the catalog and can score highly on product code.
      return rank(query).find(({ capability, score }) =>
        score >= 3 && [...capability.guardKeywords, ...capability.guardIdentifiers].some(phrase => matchesPhrase(normalized, phrase)))?.capability;
    },
    dependency: name => wrappers.get(name),
    entry: specifier => entries.get(specifier),
  };
}
