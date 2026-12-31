export interface ScreenBlock {
  kind: 'screen';
  id: string;
  version: string;
  slot: number;
  offset: number;
  source: string;
  closed: boolean;
}

export type ReplyPart = ScreenBlock | { kind: 'text'; text: string };

const header = /^`{3}screen[ \t]+([\w.-]+)@([\w.+-]+)[ \t]*\r?\n$/u;
const closing = /^`{3}[ \t]*\r?\n?$/u;

/** Offsets count UTF-16 code units in the original reply, including CRLF. */
export function splitScreenFences({ text, streaming = false }: { text: string; streaming?: boolean }): ReplyPart[] {
  const parts: ReplyPart[] = [];
  let start = 0;
  let slot = 0;
  let active: ScreenBlock | undefined;
  for (const { engine, index, end } of boundaries(text, streaming)) {
    if (!engine && active) {
      active.source = text.slice(active.offset, index);
      active.closed = true;
      active = undefined;
      start = end;
      continue;
    }
    if (!engine) continue;
    if (index > start) parts.push({ kind: 'text', text: text.slice(start, index) });
    active = { kind: 'screen', id: engine[1]!, version: engine[2]!, slot: slot++,
      offset: end, source: '', closed: false };
    parts.push(active);
  }
  if (active) {
    const source = text.slice(active.offset);
    active.source = streaming ? source.replace(/^`{1,3}[ \t]*\r?$(?![\s\S])/mu, '') : source;
  } else if (start < text.length) parts.push({ kind: 'text', text: text.slice(start) });
  return parts;
}

function* boundaries(text: string, streaming: boolean) {
  let screen = false;
  let literal = '';
  for (const match of text.matchAll(/^[^\n]*\n|^[^\n]+$/gm)) {
    const line = match[0];
    const index = match.index;
    const end = index + line.length;
    if (screen) {
      if (endsScreen(line, streaming)) {
        screen = false;
        yield { index, end, engine: null };
      }
      continue;
    }
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (!marker) continue;
    if (literal) {
      if (endsLiteral(marker, literal, line)) literal = '';
      continue;
    }
    const engine = header.exec(line);
    if (!engine) {
      literal = marker;
      continue;
    }
    screen = true;
    yield { index, end, engine };
  }
}

function endsLiteral(marker: string, literal: string, line: string): boolean {
  return marker.startsWith(literal) && line.trim() === marker;
}

function endsScreen(line: string, streaming: boolean): boolean {
  return closing.test(line) && (!streaming || line.endsWith('\n'));
}
