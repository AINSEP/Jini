/**
 * @file What a crash record may keep about the thrown value: its type, code and code locations, with
 * every path cut to one inside the application.
 */
import type { ErrorLocation } from '@jini-ai/core/contracts/observability-module';
import { errorEvidence } from './error-evidence.js';

export interface CrashFacts {
  readonly errorType: string | null;
  readonly errorCode: string | null;
  /** The causes' frames too, each under its own type and code. */
  readonly stack: string | null;
  /** The thrown value's own frames, innermost first. */
  readonly locations: readonly ErrorLocation[];
}

/** The store's secret masking. A location goes through it whole, while its scheme still marks any
 * credentials in it. */
type Masked = (text: string) => string;

const NO_FACTS: CrashFacts = { errorType: null, errorCode: null, stack: null, locations: [] };
const MAX_LINES = 100;
const MAX_LINE_CHARS = 1_024;
const MAX_LOCATIONS = 20;
const FRAME = /^\s+at (async )?(.*):(\d+):(\d+)\)?$/;
// A frame with no function name starts with its location.
const BARE_LOCATION = /^(?:\/|\\\\|[A-Za-z]:[\\/]|[a-z][a-z0-9+.-]*:)/;
const URL_SCHEME = /^[a-z][a-z0-9+.-]+:\/\//i;
const TYPE_LABEL = /^(\S+?)(?: \[(\S+)\])?$/;

function decoded(path: string): string {
  try { return decodeURIComponent(path); } catch { return path; }
}

/** Forward slashes, and no scheme, query or fragment. */
function plainPath(location: string): string {
  if (!URL_SCHEME.test(location)) return location.replaceAll('\\', '/');
  const path = location.replace(URL_SCHEME, '').split(/[?#]/)[0] ?? '';
  return decoded(path.replace(/^\/(?=[A-Za-z]:\/)/, ''));
}

/** Locations that are code or text rather than a file. */
function inlineLabel(location: string): string | undefined {
  if (location.includes('eval at ')) return '<eval>';
  return /^(?:data|blob):/i.test(location) ? '<inline>' : undefined;
}

function belowRoot(path: string, appRoot: string | undefined, masked: Masked): string | undefined {
  if (appRoot === undefined) return undefined;
  // Masked like the location, so the two still match where the rules change both.
  const root = `${plainPath(masked(appRoot)).replace(/\/+$/, '')}/`;
  // A file system root would keep every folder on the machine.
  if (root === '/' || /^[A-Za-z]:\/$/.test(root)) return undefined;
  return path.toLowerCase().startsWith(root.toLowerCase()) ? path.slice(root.length) : undefined;
}

/** A path inside the application or a dependency, else the file name alone. */
function insidePath(location: string, appRoot: string | undefined, masked: Masked): string {
  if (location.startsWith('node:')) return location;
  const label = inlineLabel(location);
  if (label !== undefined) return label;
  const path = plainPath(masked(location));
  const relative = belowRoot(path, appRoot, masked);
  if (relative !== undefined) return relative;
  const dependency = path.lastIndexOf('/node_modules/');
  return dependency === -1 ? path.slice(path.lastIndexOf('/') + 1) : path.slice(dependency + 1);
}

function splitFrame(body: string): { functionName: string | null; where: string } {
  const open = BARE_LOCATION.test(body) ? -1 : body.indexOf(' (');
  return open === -1 ? { functionName: null, where: body } : { functionName: body.slice(0, open), where: body.slice(open + 2) };
}

/** Rebuilt from its parsed parts, so nothing else on the line is written. */
function readFrame(line: string, appRoot: string | undefined, masked: Masked): { text: string; location: ErrorLocation } | undefined {
  const match = line.length > MAX_LINE_CHARS ? null : FRAME.exec(line);
  if (!match) return undefined;
  const [, async = '', body = '', row, column] = match;
  const { functionName, where } = splitFrame(body);
  const file = insidePath(where, appRoot, masked);
  const at = `${file}:${row}:${column}`;
  return {
    text: `    at ${async}${functionName === null ? at : `${functionName} (${at})`}`,
    location: { file, line: Number(row), functionName },
  };
}

function readStack(stack: string, appRoot: string | undefined, masked: Masked): Pick<CrashFacts, 'stack' | 'locations'> {
  const lines: string[] = [];
  const locations: ErrorLocation[] = [];
  let titles = 0;
  for (const line of stack.split('\n').slice(0, MAX_LINES)) {
    if (!line.startsWith(' ')) {
      titles += 1;
      lines.push(line);
      continue;
    }
    const frame = readFrame(line, appRoot, masked);
    if (frame === undefined) continue;
    lines.push(frame.text);
    if (titles === 1 && locations.length < MAX_LOCATIONS) locations.push(frame.location);
  }
  return { stack: lines.join('\n'), locations };
}

/** Never throws: a value that cannot be inspected leaves no facts. */
export function crashFacts(error: unknown, appRoot: string | undefined, masked: Masked): CrashFacts {
  if (error === undefined) return NO_FACTS;
  try {
    const evidence = errorEvidence({ error, keepMessage: false });
    const [, errorType = null, errorCode = null] = TYPE_LABEL.exec(evidence.message) ?? [];
    return { errorType, errorCode, ...readStack(evidence.stack ?? '', appRoot, masked) };
  } catch {
    return NO_FACTS;
  }
}
