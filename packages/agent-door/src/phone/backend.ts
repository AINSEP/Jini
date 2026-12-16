import { android, androidDevices } from './adb.js';
import { commands, type CommandOptions } from './exec.js';
import { PhoneError, type PhoneBackend, type PhoneDevice } from './port.js';
import { iosDevices, simulator } from './simctl.js';

export function createPhoneBackend(options: CommandOptions = {}, runner = commands(options)): PhoneBackend {
  const { run } = runner;
  let starting: string | undefined;
  return {
    async list() {
      const devices: PhoneDevice[] = [];
      const missing: string[] = [];
      for (const result of await Promise.allSettled([iosDevices(run), androidDevices(run)])) {
        if (result.status === 'fulfilled') devices.push(...result.value);
        else if (result.reason instanceof PhoneError && result.reason.code === 'missing_binary') {
          missing.push(result.reason.message);
        } else throw result.reason;
      }
      if (!devices.length && missing.length) throw new PhoneError('missing_binary', missing.join(' '));
      return devices;
    },
    async boot({ id }) {
      await run('xcrun', 'simctl', 'boot', id);
      starting = id;
    },
    async shutdown({ id }) {
      await run('xcrun', 'simctl', 'shutdown', id);
    },
    shutdownSync: device => runner.shutdownSync(device.id),
    async execute(device, action) {
      if (device.platform === 'android') return android(run, device.id, action);
      // Ownership is established before waiting, so a readiness timeout still gets cleanup.
      if (starting === device.id) {
        await run('xcrun', 'simctl', 'bootstatus', device.id);
        starting = undefined;
      }
      return simulator(run, device.id, action);
    },
  };
}
