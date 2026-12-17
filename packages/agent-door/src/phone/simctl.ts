import type { Run } from './exec.js';
import { maestro } from './maestro.js';
import { iphoneReason, PhoneError, type PhoneDevice, type PhoneAction } from './port.js';

interface Simulator { name: string; udid: string; state: string; isAvailable: boolean }
interface Hardware { name: string; identifier: string; simulator: boolean; platform: string; available: boolean }

function simulatorDevices(devices: Record<string, Simulator[]>): PhoneDevice[] {
  const result: PhoneDevice[] = [];
  for (const [runtime, sims] of Object.entries(devices)) {
    if (!runtime.includes('iOS')) continue;
    for (const sim of sims) {
      if (sim.isAvailable) result.push({ id: sim.udid, name: sim.name, platform: 'ios',
        kind: 'simulator', state: sim.state, supported: true });
    }
  }
  return result;
}

function hardwareDevices(hardware: Hardware[]): PhoneDevice[] {
  const result: PhoneDevice[] = [];
  for (const item of hardware) {
    if (!item.simulator && item.platform.endsWith('iphoneos')) {
      result.push({ id: item.identifier, name: item.name, platform: 'ios', kind: 'device',
        state: item.available ? 'connected' : 'unavailable', supported: false, reason: iphoneReason });
    }
  }
  return result;
}

export async function iosDevices(run: Run): Promise<PhoneDevice[]> {
  const data = await run('xcrun', 'simctl', 'list', 'devices', '--json');
  const { devices }: { devices: Record<string, Simulator[]> } = JSON.parse(data.toString());
  const hardware: Hardware[] = JSON.parse((await run('xcrun', 'xcdevice', 'list', '--timeout', '2')).toString());
  return [...simulatorDevices(devices), ...hardwareDevices(hardware)];
}

export async function simulator(run: Run, id: string, action: PhoneAction) {
  const sim = (...args: string[]) => run('xcrun', 'simctl', ...args);
  switch (action.kind) {
    case 'open_url':
      if (/^exps?:/i.test(action.url)) {
        const container = await sim('get_app_container', id, 'host.exp.Exponent').catch(error => {
          // simctl exits nonzero when the bundle has no container.
          if (error instanceof PhoneError && error.code === 'command_failed') return undefined;
          throw error;
        });
        if (!container?.toString().trim()) {
          throw new PhoneError('expo_missing', 'Expo Go is missing on ' + id + '. Run npx expo start then press i to install it.');
        }
      }
      await sim('openurl', id, action.url);
      return;
    case 'screenshot': return sim('io', id, 'screenshot', '--type=png', '-');
    case 'logs': {
      const seconds = action.sinceMs === undefined ? 60 : Math.ceil((Date.now() - action.sinceMs) / 1000);
      if (seconds <= 0) return [];
      const output = await sim('spawn', id, 'log', 'show', '--last', Math.min(seconds, 3600) + 's', '--style', 'compact');
      return output.toString().trimEnd().split(/\r?\n/).filter(Boolean).slice(-action.lines);
    }
    default: return maestro(run, id, 'ios', action);
  }
}
