import type { CanvasInlineDeclaration } from '../contracts.js';

// Semicolons in quoted strings, functions, custom-property blocks or comments are not delimiters.
const tokens = /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|&quot;(?:(?!&quot;)[\s\S])*&quot;|&(?:#\w+|\w+);|\\[\s\S]|[()[\]{};]/giu;
const property = /^((?:\s|\/\*[\s\S]*?\*\/)*([\w-]+)\s*:\s*)/u;
const suffix = /((?:\s|\/\*[\s\S]*?\*\/)*(?:!\s*important\s*)?)$/iu;

function declarations(source: string): string[] {
  const result: string[] = [];
  let depth = 0;
  let start = 0;
  for (const match of source.matchAll(tokens)) {
    const token = match[0];
    if (token.length !== 1) continue;
    if ('([{'.includes(token)) depth++;
    else if (')]}'.includes(token)) depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      result.push(source.slice(start, match.index + 1));
      start = match.index + 1;
    }
  }
  result.push(source.slice(start));
  return result;
}

/** Split an inline style into ordered declarations. Comments and quoted delimiters stay attached to their declaration. */
export function parseInlineStyle(source: string): readonly CanvasInlineDeclaration[] {
  const result: CanvasInlineDeclaration[] = [];
  for (const declaration of declarations(source)) {
    const match = property.exec(declaration);
    if (!match) continue;
    const end = declaration.endsWith(';') ? ';' : '';
    const body = declaration.slice(match[0].length, declaration.length - end.length);
    const priority = suffix.exec(body)?.[0] ?? '';
    const value = body.slice(0, body.length - priority.length).trim();
    if (!value) continue;
    result.push({ property: match[2]!.toLowerCase(), value, important: /!\s*important/iu.test(priority) });
  }
  return result;
}

function replaced({ declaration, updates, seen }: {
  declaration: string; updates: ReadonlyMap<string, string>; seen: Set<string>;
}): string {
  const match = property.exec(declaration);
  if (!match) return declaration;
  const key = match[2]!.toLowerCase();
  const next = updates.get(key);
  if (next === undefined) return declaration;
  seen.add(key);
  const end = declaration.endsWith(';') ? ';' : '';
  const body = declaration.slice(match[0].length, declaration.length - end.length);
  // Keep the old priority, including a duplicate declaration that wins via !important.
  return match[0] + next + (suffix.exec(body)?.[0] ?? '') + end;
}

/** Split an inline style into ordered declarations. Comments and quoted delimiters stay attached to their declaration. */
export function parseInlineStyle(source: string): readonly CanvasInlineDeclaration[] {
  const result: CanvasInlineDeclaration[] = [];
  for (const declaration of declarations(source)) {
    const match = property.exec(declaration);
    if (!match) continue;
    const end = declaration.endsWith(';') ? ';' : '';
    const body = declaration.slice(match[0].length, declaration.length - end.length);
    const priority = suffix.exec(body)?.[0] ?? '';
    const value = body.slice(0, body.length - priority.length).trim();
    if (!value) continue;
    result.push({ property: match[2]!.toLowerCase(), value, important: /!\s*important/iu.test(priority) });
  }
  return result;
}

// Lint only needs the property/value pair. Layout and Inspect also share this parser.
export type StyleDeclaration = Pick<CanvasInlineDeclaration, 'property' | 'value'>;
export { parseInlineStyle as styleDeclarations };

export function patchInlineStyle({ source, updates }: {
  source: string; updates: ReadonlyMap<string, string>;
}): string {
  const seen = new Set<string>();
  const preserved = declarations(source).map(declaration => replaced({ declaration, updates, seen })).join('');
  const append = [...updates].filter(([key]) => !seen.has(key)).map(([key, value]) => `${key}:${value}`).join(';');
  if (!append) return preserved;
  const delimiter = preserved && !preserved.trimEnd().endsWith(';') ? ';' : '';
  return preserved + delimiter + append;
}
