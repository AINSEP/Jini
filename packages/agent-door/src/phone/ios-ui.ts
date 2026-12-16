import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { center, iosHierarchy } from './hierarchy.js';
import type { Run } from './exec.js';
import { PhoneError, type PhoneAction, type Point } from './port.js';

type Gesture = Extract<PhoneAction, { kind: 'tap' | 'type' | 'swipe' | 'read' }>;

async function idb(run: Run, id: string, action: Gesture) {
  const ui = (...args: string[]) => run('idb', 'ui', ...args, '--udid', id);
  const read = async () => iosHierarchy((await ui('describe-all', '--json')).toString());
  switch (action.kind) {
    case 'read': return read();
    case 'tap': {
      const point = typeof action.target === 'string' ? center(await read(), action.target) : action.target;
      await ui('tap', String(point.x), String(point.y));
      return;
    }
    case 'type': await ui('text', action.text); return;
    case 'swipe':
      await ui('swipe', ...[action.from.x, action.from.y, action.to.x, action.to.y].map(String),
        '--duration', String(action.durationMs / 1000));
      return;
  }
}

function coordinates({ x, y }: Point) {
  return x + ',' + y;
}

async function maestro(run: Run, id: string, action: Gesture) {
  const cli = (...args: string[]) => run('maestro', '--udid', id, ...args);
  if (action.kind === 'read') return iosHierarchy((await cli('hierarchy')).toString());
  const variables: string[] = [];
  function variable(value: string) {
    variables.push('-e', 'DOOR_VALUE=' + value);
    return '${DOOR_VALUE}';
  }
  function tap(target: Point | string) {
    // Maestro text selectors are regular expressions.
    return typeof target === 'string' ? { text: variable(target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }
      : { point: coordinates(target) };
  }
  const step = action.kind === 'type' ? { inputText: variable(action.text) }
    : action.kind === 'tap' ? { tapOn: tap(action.target) }
    : { swipe: { start: coordinates(action.from), end: coordinates(action.to), duration: action.durationMs } };
  const dir = await mkdtemp(join(tmpdir(), 'agent-door-'));
  try {
    // No launchApp step: operate on the foreground application.
    const file = join(dir, 'gesture.yaml');
    await writeFile(file, 'appId: com.apple.springboard\n---\n' + JSON.stringify([step]) + '\n');
    await cli('test', ...variables, file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function iosUi(run: Run, id: string, action: Gesture) {
  try {
    return await idb(run, id, action);
  } catch (error) {
    // Never replay a gesture that could already have been delivered.
    if (!(error instanceof PhoneError && error.code === 'missing_binary')) throw error;
    return maestro(run, id, action);
  }
}
