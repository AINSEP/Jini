import { androidHierarchy, center } from './hierarchy.js';
import type { Run } from './exec.js';
import { PhoneError, type PhoneDevice, type PhoneAction } from './port.js';

export async function androidDevices(run: Run): Promise<PhoneDevice[]> {
  const output = await run('adb', 'devices', '-l');
  return output.toString().split(/\r?\n/).flatMap(line => {
    const [id, state] = line.trim().split(/\s+/);
    if (!id || !state || line.startsWith('List of devices') || line.startsWith('*')) return [];
    const name = /\bmodel:(\S+)/.exec(line)?.[1]?.replaceAll('_', ' ') ?? id;
    return [{ id, state, name, kind: id.startsWith('emulator-') ? 'emulator' : 'device',
      platform: 'android', supported: true }];
  });
}

// adb joins shell arguments before sending them to the device's POSIX shell.
function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export async function android(run: Run, id: string, action: PhoneAction) {
  const adb = (...args: string[]) => run('adb', '-s', id, ...args);
  const input = (...args: string[]) => adb('shell', 'input', ...args);
  const read = async () => androidHierarchy((await adb('exec-out', 'uiautomator', 'dump', '/dev/tty')).toString());
  switch (action.kind) {
    case 'open_url':
      if (/^exps?:/i.test(action.url)) {
        const apps = await adb('shell', 'pm', 'list', 'packages', 'host.exp.exponent');
        if (!/^package:host\.exp\.exponent\s*$/mi.test(apps.toString())) {
          throw new PhoneError('expo_missing', 'Expo Go is missing on ' + id +
            '. Install it from Google Play or run npx expo start then press a for an emulator.');
        }
      }
      await adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', quote(action.url));
      return;
    case 'screenshot': return adb('exec-out', 'screencap', '-p');
    case 'read': return read();
    case 'tap': {
      const point = typeof action.target === 'string' ? center(await read(), action.target) : action.target;
      await input('tap', String(point.x), String(point.y));
      return;
    }
    case 'type':
      // Keep literal %s across two invocations so Android won't turn it into a space.
      for (const part of action.text.split(/(?<=%)(?=s)/)) {
        await input('text', quote(part.replaceAll(' ', '%s')));
      }
      return;
    case 'swipe':
      await input('swipe', ...[action.from.x, action.from.y, action.to.x, action.to.y, action.durationMs].map(String));
      return;
    case 'logs': {
      const args = action.sinceMs === undefined ? [] : ['-v', 'epoch'];
      const output = await adb('logcat', '-d', '-t', String(action.lines), ...args);
      const since = action.sinceMs;
      return output.toString().trimEnd().split(/\r?\n/).filter(line =>
        line && (since === undefined || parseFloat(line) * 1000 >= since)).slice(-action.lines);
    }
  }
}
