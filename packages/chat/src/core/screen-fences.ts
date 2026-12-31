export interface ScreenCheckpoint {
  offset: number;
  slot: number;
  inside: boolean;
  literal: string;
  pending: string;
  midLine: boolean;
}

export type ScreenEvent =
  | { kind: 'text'; text: string }
  | { kind: 'open'; id: string; version: string; slot: number; offset: number }
  | { kind: 'source'; slot: number; offset: number; source: string }
  | { kind: 'close'; slot: number };

export interface ScreenBlock {
  kind: 'screen';
  id: string;
  version: string;
  slot: number;
  offset: number;
  source: string;
  closed: boolean;
}

type ReplyPart = ScreenBlock | { kind: 'text'; text: string };
const header = /^`{3}screen[ \t]+([\w.-]+)@([\w.+-]+)[ \t]*\r?\n$/u;
const closing = /^`{3}[ \t]*\r?\n?$/u;

function prose(state: ScreenCheckpoint, line: string): ScreenEvent {
  const text = { kind: 'text' as const, text: line };
  const marker = /^ {0,3}(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})/u.exec(line)?.[1];
  if (!marker) return text;
  if (state.literal) {
    if (marker.startsWith(state.literal) && line.trim() === marker) state.literal = '';
    return text;
  }
  const engine = header.exec(line);
  if (!engine) {
    state.literal = marker;
    return text;
  }
  state.inside = true;
  return { kind: 'open', id: engine[1]!, version: engine[2]!, slot: ++state.slot, offset: state.offset + line.length };
}

function consume(state: ScreenCheckpoint, line: string): ScreenEvent {
  if (!state.inside) return state.midLine ? { kind: 'text', text: line } : prose(state, line);
  if (!state.midLine && closing.test(line)) {
    state.inside = false;
    return { kind: 'close', slot: state.slot };
  }
  return { kind: 'source', slot: state.slot, offset: state.offset, source: line };
}

function possibleMarker(state: ScreenCheckpoint, line: string): boolean {
  if (state.midLine || line.endsWith('\n')) return false;
  return state.inside ? /^`{1,3}[ \t]*\r?$/u.test(line) : /^ {0,3}(?:[`~]|$|(?:[-+*]|\d{1,9}[.)]?)(?:[ \t]+(?:[`~]|$)|$))/u.test(line);
}

/** Offsets count UTF-16 code units in the original reply, including CRLF.
 * Persist the returned checkpoint alongside a tail cursor to resume without replaying the prefix. */
export function streamScreenFences({ chunk, checkpoint, done }: {
  chunk: string; checkpoint?: ScreenCheckpoint; done?: boolean;
}): { events: ScreenEvent[]; checkpoint: ScreenCheckpoint } {
  const state = checkpoint ? { ...checkpoint } :
    { offset: 0, slot: -1, inside: false, literal: '', pending: '', midLine: false };
  const input = state.pending + chunk;
  state.pending = '';
  const events: ScreenEvent[] = [];
  for (const [line] of input.matchAll(/[^\n]*\n|[^\n]+$/gu)) {
    if (!done && possibleMarker(state, line)) {
      state.pending = line;
      break;
    }
    events.push(consume(state, line));
    state.offset += line.length;
    state.midLine = !line.endsWith('\n');
  }
  return { events, checkpoint: state };
}

export function splitScreenFences({ text, streaming = false }: { text: string; streaming?: boolean }): ReplyPart[] {
  const parts: ReplyPart[] = [];
  for (const event of streamScreenFences({ chunk: text, done: !streaming }).events) {
    const last = parts.at(-1);
    if (event.kind === 'open') parts.push({ ...event, kind: 'screen', source: '', closed: false });
    else if (event.kind === 'text') {
      if (last?.kind === 'text') last.text += event.text;
      else parts.push(event);
    } else if (last?.kind === 'screen') {
      if (event.kind === 'close') last.closed = true;
      else last.source += event.source;
    }
  }
  return parts;
}
