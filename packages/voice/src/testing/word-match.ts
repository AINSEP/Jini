/** @file Word-by-word comparison of a transcript with the known one, for fixtures. */

function words(text: string): string[] {
  // An apostrophe joins a word ("don't"); other punctuation separates words ("well-known").
  return text.toLowerCase().replace(/['’]/g, "").split(/[\s\p{P}\p{S}]+/u).filter(Boolean);
}

/** Fewest word insertions, deletions and substitutions that turn one list into the other. */
function editDistance(from: readonly string[], to: readonly string[]): number {
  let previous = Array.from({ length: to.length + 1 }, (_value, index) => index);
  for (const [row, word] of from.entries()) {
    const current = [row + 1];
    for (const [column, other] of to.entries()) {
      const substituted = previous[column]! + (word === other ? 0 : 1);
      current.push(Math.min(substituted, previous[column + 1]! + 1, current[column]! + 1));
    }
    previous = current;
  }
  return previous[to.length]!;
}

/** Why the transcript does not match, or `undefined` when it does. */
export function wordProblem(received: string, expected: string, maxWrongWords: number): string | undefined {
  if (!Number.isInteger(maxWrongWords) || maxWrongWords < 0) throw new RangeError("maxWrongWords must be a whole number of at least 0.");
  const [heard, known] = [words(received), words(expected)];
  const wrong = known.filter((word, index) => word !== heard[index]).length;
  // Equal lengths can still hide one word dropped and another added: then shifting the words
  // explains the difference more cheaply than replacing them in place.
  if (heard.length !== known.length || editDistance(known, heard) < wrong) return "words were dropped or added";
  return wrong > maxWrongWords ? `${wrong} wrong words, at most ${maxWrongWords}` : undefined;
}
