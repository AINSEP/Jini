export interface ConsumerNames { hashes: ReadonlySet<string>; lengths: ReadonlySet<number>; }
export function hashName(word: string): string;
export const NAME_HASHES: ReadonlySet<string>;
export const NAME_LENGTHS: ReadonlySet<number>;
export const ALLOWED: Record<string, number>;
export function findNameLines(text: string, names?: ConsumerNames): number[];
export function checkConsumerNames(options: { root: string; names?: ConsumerNames; allowed?: Record<string, number> }): string[];
