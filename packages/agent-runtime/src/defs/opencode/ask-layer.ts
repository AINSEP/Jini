/**
 * @module ask-layer
 * The permission rules to append so calls to the person's MCP servers are asked about. OpenCode's
 * last matching rule wins, so the layer is an `ask` per server followed by the rules already there,
 * in their own order, with `allow` turned into `ask` and every `deny` kept. Each repeated key ends in
 * ` *`, which matches the same tool names (OpenCode makes that ending optional, and a tool name has no
 * space) while being a new key, so it lands at the end instead of replacing the rule in place.
 */

type Document = Record<string, unknown>;
export type Rule = readonly [key: string, value: unknown];

const isRecord = (value: unknown): value is Document => value !== null && typeof value === 'object' && !Array.isArray(value);
const denies = (value: unknown) => value === 'deny' || (isRecord(value) && Object.values(value).includes('deny'));
const isCatchAll = (key: string) => /^\*+$/.test(key);

/** Merges as OpenCode does: a key keeps the place where it first appeared, the later value wins, and
 * two objects merge. */
export function mergeRules(records: readonly Document[]): Document {
  const merged = new Map<string, unknown>();
  for (const [key, value] of records.flatMap(rules => Object.entries(rules))) {
    const earlier = merged.get(key);
    merged.set(key, isRecord(value) && isRecord(earlier) ? { ...earlier, ...value } : value);
  }
  return Object.fromEntries(merged);
}

/** Whether a rule with this key can decide one of the server's tools. */
function speaks(key: string, prefix: string): boolean {
  const stem = key.split(/[*?]/)[0]!;
  return key.startsWith(prefix) || (stem !== key && prefix.startsWith(stem));
}

function askInstead(value: unknown): unknown {
  if (!isRecord(value)) return value === 'deny' ? 'deny' : 'ask';
  return Object.fromEntries(Object.entries(value).map(([pattern, action]) => [pattern, askInstead(action)]));
}

/** A rule that reaches past the person's servers is repeated only for what it denies. */
function onlyDenies(value: unknown): unknown {
  if (!isRecord(value)) return value === 'deny' ? 'deny' : undefined;
  const kept = Object.entries(value).filter(([, action]) => action === 'deny');
  return kept.length ? Object.fromEntries(kept) : undefined;
}

function repeated(rules: readonly Rule[], prefixes: readonly string[]): Rule[] {
  return rules.flatMap(([key, value]): Rule[] => {
    const kept = prefixes.some(prefix => key.startsWith(prefix)) ? askInstead(value) : onlyDenies(value);
    return kept === undefined ? [] : [[`${key} *`, kept]];
  });
}

/**
 * The layer for one rule set: the global one, or an agent's own, which OpenCode applies after it.
 * Rules ahead of the last catch-all decide nothing, and a catch-all deny gets no added `ask`.
 * `everyServer` asks for a server no rule mentions; an agent's own rules need that only when their
 * catch-all would override the global layer.
 */
export function askLayer(
  { rules, prefixes, everyServer }: { rules: Document; prefixes: readonly string[]; everyServer: boolean },
): Rule[] {
  const entries = Object.entries(rules);
  const last = entries.findLastIndex(([key]) => isCatchAll(key));
  const live = entries.slice(last + 1).filter(([key]) => prefixes.some(prefix => speaks(key, prefix)));
  const asks = (everyServer || last >= 0) && !(last >= 0 && denies(entries[last]![1]));
  // `**` matches as `*` does, and does not replace an existing `*` key in its earlier place.
  const blanket = asks ? prefixes.map((prefix): Rule => [Object.hasOwn(rules, `${prefix}*`) ? `${prefix}**` : `${prefix}*`, 'ask']) : [];
  return [...blanket, ...repeated(live, prefixes)];
}
