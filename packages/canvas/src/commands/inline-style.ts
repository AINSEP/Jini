import type { CanvasInlineDeclaration } from '../contracts.js';

// Keep strings, comments, identifiers and escapes whole before interpreting punctuation.
const tokens = /\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*(?:"|$)|'(?:\\[\s\S]|[^'\\])*(?:'|$)|[#@]?(?:[\w\u0080-\uFFFF-]|\\(?:[a-f\d]{1,6}[\t\n\f\r ]?|[^\n\f\r]))+|[^\t\n\f\r ]/giu;
// Writers see raw HTML attribute values, where an entity's semicolon is not a CSS delimiter.
const rawTokens = new RegExp(/&quot;(?:(?!&quot;)[\s\S])*&quot;|&(?:#\w+|\w+);/.source + tokens.source, 'giu');
const property = /^((?:\s|\/\*[\s\S]*?\*\/)*([\w\u0080-\uFFFF-]+)(?:\s|\/\*[\s\S]*?\*\/)*:\s*)/u;

function declarations(source: string, lexer: RegExp): string[] {
  const result: string[] = [];
  let depth = 0;
  let start = 0;
  for (const { 0: token, index } of source.matchAll(lexer)) {
    if (token.length !== 1) continue;
    if ('([{'.includes(token)) depth++;
    else if (')]}'.includes(token)) depth = Math.max(0, depth - 1);
    else if (token === ';' && depth === 0) {
      // Semicolons in quoted strings, functions, custom-property blocks or comments are not delimiters.
      result.push(source.slice(start, index + 1));
      start = index + 1;
    }
  }
  result.push(source.slice(start));
  return result;
}

function propertyName(name: string): string {
  return name.startsWith('--') ? name : name.toLowerCase();
}

function styleTokens(value: string, lexer: RegExp): RegExpMatchArray[] {
  return [...value.matchAll(lexer)].filter(([token]) => !token.startsWith('/*'));
}

function priorityAt(parts: readonly RegExpMatchArray[]): number | undefined {
  const name = parts.at(-1)?.[0];
  const marker = parts.at(-2);
  return name?.toLowerCase() === 'important' && marker?.[0] === '!' ? marker.index : undefined;
}

function authoredValue(body: string, priority: number | undefined, keyword: RegExpMatchArray | undefined): string {
  if (priority === undefined || !keyword) return body.trim();
  // Strip the priority tokens while retaining comments surrounding and between them.
  const start = keyword.index!;
  return (body.slice(0, priority) + body.slice(priority + 1, start).trim() + body.slice(start + keyword[0].length)).trim();
}

export function readInlineStyle(source: string, { rawAttribute = false } = {}): readonly CanvasInlineDeclaration[] {
  const lexer = rawAttribute ? rawTokens : tokens;
  return declarations(source, lexer).flatMap(declaration => {
    const match = property.exec(declaration);
    if (!match) return [];
    const end = declaration.endsWith(';') ? -1 : declaration.length;
    const body = declaration.slice(match[0].length, end);
    const parts = styleTokens(body, lexer);
    const priority = priorityAt(parts);
    return [{ property: propertyName(match[2]!), value: authoredValue(body, priority, parts.at(-1)), important: priority !== undefined }];
  });
}

const escapedIdentifier = /\\(?:([a-f\d]{1,6})[\t\n\f\r ]?|([^\n\f\r]))/giu;

function identifierValue(identifier: string): string {
  return identifier.replace(escapedIdentifier, (_, hex: string | undefined, character: string) => {
    if (hex === undefined) return character;
    const value = Number.parseInt(hex, 16);
    // CSS substitutes the replacement character for null, surrogates and out-of-range escapes.
    return value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff) ? String.fromCodePoint(value) : '\ufffd';
  });
}

function variableName(parts: readonly RegExpMatchArray[], index: number): string | undefined {
  const functionName = parts[index]!;
  const [open, argument, delimiter] = parts.slice(index + 1, index + 4);
  if (!open || !argument || !delimiter) return undefined;
  // Adjacent punctuation is required to form a CSS function token.
  if (open[0] !== '(' || open.index !== functionName.index! + functionName[0].length) return undefined;
  if (identifierValue(functionName[0]).toLowerCase() !== 'var') return undefined;
  const name = identifierValue(argument[0]);
  const end = delimiter[0];
  if (end !== ',' && end !== ')') return undefined;
  return /^--./su.test(name) ? name : undefined;
}

export function variableNames(value: string): readonly string[] {
  const parts = styleTokens(value, tokens);
  return parts.flatMap((_, index) => variableName(parts, index) ?? []);
}

export function literalValue(value: string): string {
  // Substitute whitespace so adjacent tokens cannot become a single literal.
  return value.replace(tokens, token => token.startsWith('/*') ? ' ' : token).trim();
}

function trailingSyntax(body: string): string {
  const parts = styleTokens(body, rawTokens);
  const lastValue = priorityAt(parts) === undefined ? parts.at(-1) : parts.at(-3);
  return body.slice(lastValue ? lastValue.index! + lastValue[0].length : 0);
}

function replaced({ declaration, updates, seen }: {
  declaration: string; updates: ReadonlyMap<string, string | null>; seen: Set<string>;
}): string {
  const match = property.exec(declaration);
  if (!match) return declaration;
  const key = propertyName(match[2]!);
  const next = updates.get(key);
  if (next === undefined) return declaration;
  seen.add(key);
  // Remove every obsolete declaration, including duplicates with a higher priority.
  if (next === null) return [...declaration.matchAll(rawTokens)]
    .map(([token]) => token).filter(token => token.startsWith('/*')).join('');
  const end = declaration.endsWith(';') ? ';' : '';
  const body = declaration.slice(match[0].length, declaration.length - end.length);
  // Keep the old priority, including a duplicate declaration that wins via !important.
  return match[0] + next + trailingSyntax(body) + end;
}

export function patchInlineStyle({ source, updates }: {
  source: string; updates: ReadonlyMap<string, string | null>;
}): string {
  const seen = new Set<string>();
  const preserved = declarations(source, rawTokens).map(declaration => replaced({ declaration, updates, seen })).join('');
  const append = [...updates].filter(([key, value]) => value !== null && !seen.has(key)).map(([key, value]) => key + ':' + value).join(';');
  if (!append) return preserved;
  const delimiter = preserved && !preserved.trimEnd().endsWith(';') ? ';' : '';
  return preserved + delimiter + append;
}

const attributeEntities: ReadonlyMap<string, string> = new Map([
  ['quot', '"'], ['apos', "'"], ['amp', '&'], ['lt', '<'], ['gt', '>'],
  ['semi', ';'], ['colon', ':'], ['lpar', '('], ['rpar', ')'], ['Tab', '\t'], ['NewLine', '\n'],
]);

export function decodeStyleAttribute(source: string): string {
  return source.replace(/&(#(?:x[\da-f]+|\d+)|[a-z]+);/giu, (original, entity: string) => {
    if (!entity.startsWith('#')) return attributeEntities.get(entity) ?? original;
    const hex = entity[1]?.toLowerCase() === 'x';
    const point = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    // Reject code points HTML cannot decode as themselves.
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '\ufffd';
  });
}
