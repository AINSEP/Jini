import type { CanvasSnapshot, CanvasToken } from '../contracts.js';
import { invalid } from './input.js';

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
