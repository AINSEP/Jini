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

export interface StyleDeclaration {
  readonly property: string;
  readonly value: string;
}

/** Read-only declaration split that keeps quoted, parenthesized and commented delimiters intact. */
export function styleDeclarations(source: string): StyleDeclaration[] {
  return declarations(source).flatMap(declaration => {
    const match = property.exec(declaration);
    if (!match) return [];
    const end = declaration.endsWith(';') ? 1 : 0;
    const body = declaration.slice(match[0].length, declaration.length - end);
    return [{ property: match[2]!.toLowerCase(), value: body.replace(/!\s*important\s*$/iu, '').trim() }];
  });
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
