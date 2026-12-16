import { PhoneError, iphoneReason, type PhoneAction, type PhoneBackend, type PhoneDevice } from './port.js';

function running(device: PhoneDevice) {
  return /^(booted|device|online|connected|running)$/i.test(device.state);
}

function choose(devices: PhoneDevice[], id?: string) {
  const device = id !== undefined ? devices.find(d => d.id === id)
    : devices.find(d => d.supported && running(d))
      ?? devices.find(d => d.supported && d.state === 'Shutdown')
      ?? devices[0];
  if (!device) throw new PhoneError('unavailable', 'No matching device. Connect a device or install a simulator.');
  if (device.platform === 'ios' && device.kind === 'device') throw new PhoneError('unsupported', iphoneReason);
  if (!device.supported) throw new PhoneError('unsupported', device.reason ?? 'Unsupported device.');
  return device;
}

/** Serialize selection and ownership changes, leaving unrelated device commands concurrent. */
export function createPhoneSession(backend: PhoneBackend, idleMs = 600_000) {
  if (!Number.isSafeInteger(idleMs) || idleMs < 1 || idleMs > 2_147_483_647) {
    throw new PhoneError('invalid_input', 'idleMs must be a positive timer duration.');
  }
  let owned: PhoneDevice | undefined;
  let timer: NodeJS.Timeout | undefined;
  let barrier = Promise.resolve();
  const pending = new Map<string, Promise<void>>();
  let closing: Promise<void> | undefined;

  function exclusive<T>(work: () => Promise<T>) {
    const result = barrier.then(work);
    barrier = result.then(() => {}, () => {});
    return result;
  }

  function onExit() {
    if (owned) backend.shutdownSync(owned);
  }

  async function release() {
    if (!owned) return;
    await backend.shutdown(owned);
    process.off('exit', onExit);
    owned = undefined;
  }

  function armIdle() {
    clearTimeout(timer);
    if (!owned || closing || pending.has(owned.id)) return;
    timer = setTimeout(() => {
      void exclusive(async () => {
        if (owned && !pending.has(owned.id)) await release();
      }).catch(armIdle);
    }, idleMs);
    timer.unref();
  }

  async function select(id?: string) {
    if (owned && (!id || owned.id === id)) return owned;
    const device = choose(await backend.list(), id);
    if (running(device)) return device;
    if (device.kind === 'device' || device.state !== 'Shutdown') {
      throw new PhoneError('unavailable', 'Device is ' + device.state + '. Check its connection and authorization.');
    }
    if (owned) return owned;
    await backend.boot(device);
    owned = device;
    process.once('exit', onExit);
    return device;
  }

  return {
    list: () => backend.list(),
    async run(action: PhoneAction, id?: string) {
      if (closing) throw new PhoneError('unavailable', 'Phone session closed.');
      if (action.kind === 'open_url' && (!/^(?:exps?|https?):\/\/[^/\s]/i.test(action.url) ||
        !URL.canParse(action.url) || !new URL(action.url).hostname)) {
        throw new PhoneError('invalid_input', 'Use an exp://, exps://, http:// or https:// URL.');
      }
      const { result } = await exclusive(async () => {
        const device = await select(id);
        if (owned === device) clearTimeout(timer);
        const result = (pending.get(device.id) ?? Promise.resolve()).then(() => backend.execute(device, action));
        function finish() {
          if (pending.get(device.id) !== tail) return;
          pending.delete(device.id);
          if (owned === device) armIdle();
        }
        const tail = result.then(finish, finish);
        pending.set(device.id, tail);
        return { result };
      });
      return result;
    },
    close() {
      return closing ??= exclusive(async () => {
        clearTimeout(timer);
        await Promise.all(pending.values());
        await release();
      });
    },
  };
}
