import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { center, maestroHierarchy } from './hierarchy.js';
import type { Run } from './exec.js';
import type { PhoneDevice, PhoneAction, Point } from './port.js';

type Gesture = Extract<PhoneAction, { kind: 'tap' | 'type' | 'swipe' | 'read' }>;

function coordinates({ x, y }: Point) {
  return x + ',' + y;
}

export async function maestro(run: Run, id: string, platform: PhoneDevice['platform'], action: Gesture) {
  const cli = (...args: string[]) => run('maestro', '--udid', id, ...args);
  const read = async () => maestroHierarchy((await cli('hierarchy')).toString());
  if (action.kind === 'read') return read();

  const variables: string[] = [];
  let step;
  if (action.kind === 'type') {
    variables.push('-e', 'DOOR_VALUE=' + action.text);
    step = { inputText: '${DOOR_VALUE}' };
  } else if (action.kind === 'tap') {
    // Match the same literal labels returned by read, including regex metacharacters.
    const point = typeof action.target === 'string' ? center(await read(), action.target) : action.target;
    step = { tapOn: { point: coordinates(point) } };
  } else {
    step = { swipe: { start: coordinates(action.from), end: coordinates(action.to), duration: action.durationMs } };
  }
  const dir = await mkdtemp(join(tmpdir(), 'agent-door-'));
  try {
    // No launchApp step: operate on the foreground application.
    const appId = platform === 'ios' ? 'com.apple.springboard' : 'com.android.settings';
    const file = join(dir, 'gesture.yaml');
    await writeFile(file, 'appId: ' + appId + '\n---\n' + JSON.stringify([step]) + '\n');
    await cli('test', ...variables, file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
