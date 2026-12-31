export interface ScreenCheckpoint {
  offset: number;
  slot: number;
  inside: boolean;
  literal: string;
  listIndent?: number;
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

function withoutListIndent(state: ScreenCheckpoint, line: string): string {
  if (!state.listIndent) return line;
  const prefix = line.slice(0, state.listIndent);
  return /^[ \t]*$/u.test(prefix) ? line.slice(prefix.length) : line;
}

const listPrefix = /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+/u;
const fenceStart = /^ {0,3}(`{3,}|~{3,})/u;

function closeLiteral(state: ScreenCheckpoint, line: string): void {
  const end = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?\n?$/u.exec(withoutListIndent(state, line))?.[1];
  if (end?.startsWith(state.literal)) {
    state.literal = '';
    delete state.listIndent;
  }
}

function prose(state: ScreenCheckpoint, line: string): ScreenEvent {
  const text = { kind: 'text' as const, text: line };
  if (state.literal) {
    closeLiteral(state, line);
    return text;
  }
  const prefix = listPrefix.exec(line)?.[0] ?? '';
  const marker = fenceStart.exec(line.slice(prefix.length))?.[1];
  if (!marker) return text;
  const engine = header.exec(line);
  if (!engine) {
    state.literal = marker;
    if (prefix.trim()) state.listIndent = prefix.length;
    return text;
  }
  state.inside = true;
  state.slot += 1;
  return { kind: 'open', id: engine[1]!, version: engine[2]!, slot: state.slot, offset: state.offset + line.length };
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
  if (state.literal) return /^ {0,3}(?:[`~]|$)/u.test(withoutListIndent(state, line));
  if (state.inside) return /^`{1,3}[ \t]*\r?$/u.test(line);
  return possibleOpening(line);
}

function possibleOpening(line: string): boolean {
  if (/^ {0,3}(?:[`~]|$)/u.test(line)) return true;
  const prefix = listPrefix.exec(line)?.[0];
  if (prefix) return prefix.length === line.length || /[`~]/u.test(line.charAt(prefix.length));
  return /^ {0,3}(?:[-+*]|\d{1,9}[.)]?)$/u.test(line);
}

function* replyLines(input: string) {
  let start = 0;
  while (start < input.length) {
    const newline = input.indexOf('\n', start);
    if (newline === -1) {
      yield input.slice(start);
      return;
    }
    yield input.slice(start, newline + 1);
    start = newline + 1;
  }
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
  for (const line of replyLines(input)) {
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

function appendEvent(parts: ReplyPart[], event: ScreenEvent): void {
  const last = parts.at(-1);
  if (event.kind === 'text') {
    if (last?.kind === 'text') last.text += event.text;
    else parts.push(event);
    return;
  }
  if (event.kind === 'open') {
    parts.push({ ...event, kind: 'screen', source: '', closed: false });
    return;
  }
  if (last?.kind !== 'screen') return;
  if (event.kind === 'close') last.closed = true;
  else last.source += event.source;
}

export function splitScreenFences({ text, streaming = false }: { text: string; streaming?: boolean }): ReplyPart[] {
  const parts: ReplyPart[] = [];
  for (const event of streamScreenFences({ chunk: text, done: !streaming }).events) {
    appendEvent(parts, event);
  }
  return parts;
}
