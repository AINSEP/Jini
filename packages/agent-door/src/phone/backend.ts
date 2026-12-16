import { android, androidDevices } from './adb.js';
import { launchEmulator, type Emulator } from './emulator.js';
import { commands, type CommandOptions } from './exec.js';
import { PhoneError, type PhoneBackend, type PhoneDevice } from './port.js';
import { iosDevices, simulator } from './simctl.js';

export function createPhoneBackend(options: CommandOptions = {}, runner = commands(options), launch = launchEmulator): PhoneBackend {
  const { run } = runner;
  let starting: string | undefined;
  let emulator: Emulator | undefined;
  let avd: PhoneDevice | undefined;
  async function discoverAndroid() {
    const devices = await androidDevices(run);
    if (emulator && avd) {
      const current = devices.find(d => d.id === emulator?.serial);
      if (current) Object.assign(current, { id: avd.id, name: avd.name });
    }
    // adb only knows running transports. Consult the SDK for a cold AVD on an empty host.
    if (devices.length) return devices;
    const names = (await run('emulator', '-list-avds')).toString().split(/\r?\n/).filter(Boolean);
    for (const name of names) devices.push({ id: 'avd:' + name, name, platform: 'android',
      kind: 'emulator', state: 'Shutdown', supported: true });
    return devices;
  }
  return {
    async list() {
      const devices: PhoneDevice[] = [];
      const missing: string[] = [];
      for (const result of await Promise.allSettled([iosDevices(run), discoverAndroid()])) {
        if (result.status === 'fulfilled') devices.push(...result.value);
        else if (result.reason instanceof PhoneError && result.reason.code === 'missing_binary') {
          missing.push(result.reason.message);
        } else throw result.reason;
      }
      if (!devices.length && missing.length) throw new PhoneError('missing_binary', missing.join(' '));
      return devices;
    },
    async boot(device) {
      if (device.platform === 'android') {
        emulator = await launch(options, run, device.name);
        avd = device;
        return;
      }
      const { id } = device;
      await run('xcrun', 'simctl', 'boot', id);
      starting = id;
    },
    async shutdown({ id, platform }) {
      if (platform === 'android') {
        emulator?.stop();
        await emulator?.exited;
        emulator = undefined;
        avd = undefined;
        return;
      }
      await run('xcrun', 'simctl', 'shutdown', id);
    },
    shutdownSync: device => device.platform === 'android' ? emulator?.stop() : runner.shutdownSync(device.id),
    async execute(device, action) {
      if (device.platform === 'android') {
        const serial = avd?.id === device.id && emulator ? emulator.serial : device.id;
        return android(run, serial, action);
      }
      // Ownership is established before waiting, so a readiness timeout still gets cleanup.
      if (starting === device.id) {
        await run('xcrun', 'simctl', 'bootstatus', device.id);
        starting = undefined;
      }
      return simulator(run, device.id, action);
    },
  };
}
