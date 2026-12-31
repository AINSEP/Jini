import { readFileSync } from 'node:fs';
import { indexCapabilities, scoreGuardPhrases, tokens } from './bm25.js';

export interface Capability {
  entryPoint: string;
  capability: string;
  keywords: string[];
  wraps: string[];
  guardSignals?: string[];
  importLine: string;
  guardKeywords: string[];
  guardIdentifiers: string[];
  guardPhrases: { phrase: string; score: number }[];
}

export function loadCapabilities(): Capability[] {
  return scoreGuardPhrases(JSON.parse(readFileSync(new URL('../../capabilities.json', import.meta.url), 'utf8')) as Omit<Capability, 'guardPhrases'>[]);
}

export interface CapabilityMatcher {
  search(query: string): Capability[];
  strong(query: string): Capability | undefined;
  dependency(name: string): Capability | undefined;
  signals?: ReadonlyMap<string, Capability>;
  entry(specifier: string): Capability | undefined;
}

function dependencyIndex(capabilities: Capability[]): Map<string, Capability> {
  const wrappers = new Map<string, Capability>();
  // Reviewed entries have a specific import for the isolated capability.
  // A `/plugins/` subpath adapts a library to one package's own port, so it owns the library only
  // when no general capability wraps it.
  const rank = (entry: Capability) => (entry.guardKeywords.length ? 0 : 2) + (entry.entryPoint.includes('/plugins/') ? 1 : 0);
  const byIntent = [...capabilities].sort((a, b) => rank(a) - rank(b));
  for (const entry of byIntent) {
    for (const name of entry.wraps) if (!wrappers.has(name)) wrappers.set(name, entry);
  }
  return wrappers;
}

function searchIndex(documents: ReturnType<typeof indexCapabilities<Capability>>, query: string): Capability[] {
  const terms = [...new Set(tokens(query))];
  return documents.map(({ capability, weight }) => ({
    capability,
    score: terms.reduce((sum, term) => sum + weight(term), 0),
  })).filter(result => result.score > 0).sort((a, b) => b.score - a.score).slice(0, 5)
    .map(result => result.capability);
}

function scoreMatch(capability: Capability, query: string): number {
  return capability.guardPhrases.reduce((best, { phrase, score }) =>
    query.includes(` ${phrase} `) ? Math.max(best, score) : best, 0);
}

export function createCapabilityMatcher(capabilities: Capability[]): CapabilityMatcher {
  const entries = new Map(capabilities.map(capability => [capability.entryPoint, capability]));
  const wrappers = dependencyIndex(capabilities);
  const guarded = capabilities.filter(capability => capability.guardPhrases.length);
  let documents: ReturnType<typeof indexCapabilities<Capability>> | undefined;
  return {
    search: query => searchIndex(documents ??= indexCapabilities(capabilities), query),
    strong(query) {
      const normalized = ` ${tokens(query).join(' ')} `;
      // Generic terms such as “model” and “history” are insufficient evidence
      // for a denial. Only matched reviewed phrases or exported API names score.
      return guarded.map(capability => ({ capability, score: scoreMatch(capability, normalized) }))
        .filter(result => result.score >= 3).sort((a, b) => b.score - a.score)[0]?.capability;
    },
    signals: new Map(capabilities.flatMap(capability =>
      (capability.guardSignals ?? []).map(signal => [signal, capability] as const))),
    dependency: name => wrappers.get(name),
    entry: specifier => entries.get(specifier),
  };
}
