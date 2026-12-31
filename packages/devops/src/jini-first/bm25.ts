import type { Capability } from './index.js';

/** A committed manifest row: only what its own entry decides, so adding one entry changes no other row. */
type CapabilityRow = Omit<Capability, 'guardPhrases'>;

export function tokens(text: string): string[] {
  return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

function frequency(words: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
  return counts;
}

export function indexCapabilities<Row extends CapabilityRow>(capabilities: Row[]) {
  const documents = capabilities.map(capability => {
    const words = tokens([capability.capability, ...capability.keywords, ...capability.guardKeywords].join(' '));
    return { capability, length: words.length, counts: frequency(words) };
  });
  const frequencies = frequency(documents.flatMap(document => [...document.counts.keys()]));
  const average = documents.reduce((total, document) => total + document.length, 0) / documents.length || 1;
  return documents.map(({ capability, length, counts }) => ({
    capability,
    weight(term: string): number {
      const count = counts.get(term) ?? 0;
      const df = frequencies.get(term) ?? 0;
      const idf = Math.log1p((documents.length - df + 0.5) / (df + 0.5));
      const lengthFactor = 1.2 * (0.25 + 0.75 * length / average);
      return idf * (count * 2.2) / (count + lengthFactor);
    },
  }));
}

/** Adds each row's blocking phrases with their rarity across all the rows, which is why the scores
 * are computed on load and never committed. */
export function scoreGuardPhrases(capabilities: CapabilityRow[]): Capability[] {
  return indexCapabilities(capabilities).map(({ capability, weight }) => {
    const phrases = [...capability.guardKeywords, ...capability.guardIdentifiers];
    // Publish the scores for the phrases that can trigger a block. The hook
    // can rank its matches without indexing thousands of unrelated exports.
    // Publishing happens on load, which indexes every row once; ranking then indexes nothing.
    const guardPhrases = phrases.map(phrase => {
      const words = tokens(phrase);
      const score = [...new Set(words)].reduce((sum, term) => sum + weight(term), 0);
      return { phrase: words.join(' '), score: Number(score.toFixed(6)) };
    });
    return { ...capability, guardPhrases };
  });
}
