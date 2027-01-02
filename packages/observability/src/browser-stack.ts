/** @file Rebuilds the frames of a page's stack from their parsed parts, as Chromium writes them, so that
 * nothing else on a line leaves the page. A name or file that is not shaped like code is left out and
 * the frame is kept. */
import { crashFacts } from '@jini-ai/core/errors/group';
import { errorProperty } from './local-error.js';

type Mask = (text: string) => string;
interface Frame { readonly name?: string | undefined; readonly where: string; readonly async: boolean }

const ANONYMOUS = '<anonymous>';
const MAX_LINES = 100;
// The path rules take quadratic time on a long line, and a stack can be any text.
const MAX_LINE_CHARS = 1_024;
const PART = String.raw`(?:#?[\w$]+|wasm-function\[\d+\]|<(?:anonymous|static_initializer|instance_members_initializer|\?)>)`;
const PATH = String.raw`${PART}(?:\.${PART})*`;
const NAME = new RegExp(String.raw`^(?:(?:(?:new|get|set) )?${PATH}(?: \[as ${PATH}\])?|(?:global|module|eval) code)$`);
const FILE = /^(?:[\w.-]+|<(?:eval|inline)>)$/;
const POSITION = /^(.*):(\d+:\d+)$/;
const WASM_POSITION = /^(?:(.*):)?(wasm-function\[\d+\]:0x[\da-f]+)$/;
/** What an engine writes where a built-in function has no file. */
const NO_FILE = /^(?:<anonymous>|native|index \d+)$/;
const URL_START = /^(?:data:|(?:blob:)?[a-z][a-z0-9+.-]*:\/\/)/i;
const GECKO_NAME = /^(?:(?:[\w .-]+\*|async )?(?:[gs]et )?[^\s@]*|(?:global|module|eval) code)$/;

/** `at name (where)` or `at where`. */
function chromiumFrame(line: string): Frame | undefined {
  const [, async, body] = /^\s+at (async )?(.*)$/.exec(line) ?? [];
  if (body === undefined) return undefined;
  const open = body.endsWith(')') ? body.indexOf(' (') : -1;
  return open === -1 ? { where: body, async: async !== undefined }
    : { name: body.slice(0, open), where: body.slice(open + 2, -1), async: async !== undefined };
}

/** The name without the `<` marks that end it, nor the one `/` before them. */
function withoutEndMarks(name: string): string {
  let end = name.length;
  while (name[end - 1] === '<') end -= 1;
  if (end === name.length) return name;
  return name.slice(0, name[end - 1] === '/' ? end - 1 : end);
}

/** `async*load/inner<` names what started the work, then the function inside its parents. */
function geckoName(name: string): Pick<Frame, 'name' | 'async'> {
  const own = withoutEndMarks(name.replace(/^(?:.*\*|async )/, '')).replaceAll('/<', '').replaceAll('/', '.');
  return { name: own || undefined, async: /(?:^async )|\*/.test(name) };
}

function nativeFrame({ name = ANONYMOUS, async }: Pick<Frame, 'name' | 'async'>): Frame {
  return { name, where: 'native', async };
}

/** `name@where`, or `where` alone: how Firefox and Safari write a frame. */
function geckoFrame(line: string): Frame | undefined {
  const at = URL_START.test(line) ? -1 : line.indexOf('@');
  const name = line.slice(0, Math.max(at, 0));
  const where = line.slice(at + 1);
  if (!GECKO_NAME.test(name)) return undefined;
  if (/^\[(?:native|wasm) code\]$/.test(where)) return nativeFrame(geckoName(name));
  const placed = URL_START.test(where) && (POSITION.test(where) || WASM_POSITION.test(where));
  return placed ? { ...geckoName(name), where } : undefined;
}

/** The file name alone, by the rules a stored crash record uses for its paths. */
function fileOf(location: string, mask: Mask): string | undefined {
  const file = / line \d+ > \w+$/.test(location) ? '/<eval>'
    : crashFacts({ stack: `Error\n    at f (${location}:1:1)` }, undefined, mask).locations[0]?.file;
  if (file === undefined || file === ANONYMOUS) return file;
  const name = file.slice(file.lastIndexOf('/') + 1).replace(/^node:/, '');
  return `/${FILE.test(name) ? name : '<unknown>'}`;
}

/** The places a frame can be written with, from the most telling to the least. None when it has no location. */
function placesOf(where: string, mask: Mask): string[] {
  const wasm = WASM_POSITION.exec(where);
  const [, location, position] = wasm ?? POSITION.exec(where) ?? [];
  if (position === undefined) return [];
  const file = location === undefined ? ANONYMOUS : fileOf(location, mask);
  return file === undefined ? [] : [`${file}:${position}`, `/<unknown>:${position}`];
}

/** Each way to write the frame, from the most telling to the least. */
function renderings({ name, where, async }: Frame, mask: Mask): string[] {
  const start = `    at ${async ? 'async ' : ''}`;
  const named = name !== undefined && NAME.test(name) ? [name] : [];
  // Alone on a line, only `<anonymous>` is a place; the other words could be anything.
  if (NO_FILE.test(where)) return name === undefined && where !== ANONYMOUS ? [] : [...named, ANONYMOUS].map(label => `${start}${label} (${where})`);
  return placesOf(where, mask).flatMap(place => [...named.map(label => `${start}${label} (${place})`), `${start}${place}`]);
}

/** The lines that may hold frames. Chromium opens a stack with the error's title, whose message can span
 * lines shaped like frames; Firefox and Safari write frames only. */
function frameLines(error: unknown): { lines: string[]; read: (line: string) => Frame | undefined } {
  const stack = errorProperty(error, 'stack');
  const message = errorProperty(error, 'message');
  const text = typeof stack === 'string' ? stack : '';
  const said = typeof message === 'string' ? message : '';
  const first = text.split('\n', 1)[0] ?? '';
  // Chromium can open with the message alone, which then ends its line. In a Firefox or Safari stack the first
  // frame can start with the same letters.
  const opensWithMessage = said !== '' && `${text}\n`.startsWith(`${said}\n`);
  if (geckoFrame(first) && !opensWithMessage) return { lines: text.split('\n', MAX_LINES), read: geckoFrame };
  const at = said ? text.indexOf(said) : -1;
  return { lines: text.slice(at === -1 ? 0 : at + said.length).split('\n', MAX_LINES + 1).slice(1), read: chromiumFrame };
}

/** The error's frames under `title`, in order, whole, and together at most `limit` characters.
 * A rendering that `mask` would change is not used. */
export function browserStack({ error, title, mask, limit }: { error: unknown; title: string; mask: Mask; limit: number }): string {
  const { lines, read } = frameLines(error);
  let stack = title;
  for (const line of lines) {
    const frame = line.length > MAX_LINE_CHARS ? undefined : read(line);
    const text = frame && renderings(frame, mask).find(candidate => mask(candidate) === candidate);
    if (text !== undefined) {
      if (stack.length + 1 + text.length > limit) break;
      stack += `\n${text}`;
    }
  }
  return stack.slice(0, limit);
}
