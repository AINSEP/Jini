import type { CanvasInlineDeclaration, CanvasScreenInspection, CanvasSnapshot, CanvasToken } from '../contracts.js';
import { invalid } from './input.js';
import { literalValue, variableNames } from './inline-style.js';

const values: Record<CanvasToken['type'], RegExp> = {
  color: /^(?:#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})|transparent|currentColor)$/iu,
  length: /^-?(?:0|\d{1,4}(?:\.\d{1,4})?(?:px|rem|em|%))$/u,
  number: /^-?\d{1,6}(?:\.\d{1,4})?$/u,
};

export function setToken({ board, token }: { board: CanvasSnapshot; token: CanvasToken }): CanvasSnapshot {
  if (!/^--[a-z][a-z0-9-]{0,63}$/u.test(token.name) || !values[token.type].test(token.value)) {
    invalid('Enter a named CSS variable with a value matching its token type.');
  }
  return { ...board, tokens: [...board.tokens.filter(row => row.name !== token.name), token] };
}

const literalTypes: readonly [RegExp, CanvasToken['type']][] = [
  [/^(?:color|(?:background|border(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?|outline|text-decoration|caret|accent|column-rule|text-emphasis)-color|fill|stroke|stop-color|flood-color|lighting-color)$/u, 'color'],
  [/^(?:(?:(?:min|max)-)?(?:width|height|inline-size|block-size)|(?:row-|column-)?gap|(?:margin|padding|inset)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?|top|right|bottom|left|font-size|letter-spacing|word-spacing|text-indent|flex-basis|border(?:-(?:top|right|bottom|left))?-width|border-radius|outline-(?:width|offset)|stroke-width)$/u, 'length'],
  [/^(?:opacity|(?:fill|stroke|stop|flood)-opacity|flex-grow|flex-shrink|order|z-index|font-weight|orphans|widows)$/u, 'number'],
];

export function tokenReadback(declarations: readonly CanvasInlineDeclaration[], tokens: readonly CanvasToken[]): Pick<CanvasScreenInspection, 'references' | 'matches'> {
  const byName = new Map(tokens.map(token => [token.name, token.value]));
  const byLiteral = new Map<string, CanvasToken[]>();
  for (const token of tokens) {
    const key = literalKey(token.type, token.value);
    const matches = byLiteral.get(key) ?? [];
    matches.push(token);
    byLiteral.set(key, matches);
  }
  return {
    references: declarations.flatMap(({ property, value }) => variableNames(value).map(name => {
      const resolved = byName.get(name);
      return { property, name, ...(resolved === undefined ? {} : { value: resolved }) };
    })),
    matches: declarations.flatMap(({ property, value }) => {
      const type = literalTypes.find(([pattern]) => pattern.test(property))?.[1];
      // Unknown or multi-type properties lack enough evidence for a probable match.
      if (!type) return [];
      return (byLiteral.get(literalKey(type, literalValue(value))) ?? []).map(token => ({ property, ...token }));
    }),
  };
}

function literalKey(type: CanvasToken['type'], value: string): string {
  return type + ':' + value.toLowerCase();
}
