// Release only. Keep real-device checks out of routine CI and development loops.
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { createPhoneBackend, createPhoneSession } from '../src/phone.ts';

const [deviceId, url, label] = process.argv.slice(2);
const session = createPhoneSession(createPhoneBackend());
try {
  const devices = await session.list();
  console.table(devices);
  if (deviceId) {
    const run = action => session.run(action, deviceId);
    if (url) {
      await run({ kind: 'open_url', url });
      await wait(3000);
    }
    const elements = await run({ kind: 'read' });
    assert.ok(elements.length, 'Empty hierarchy');
    if (label) await run({ kind: 'tap', target: label });
    const png = await run({ kind: 'screenshot' });
    assert.equal(Buffer.from(png).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    const logs = await run({ kind: 'logs', lines: 10 });
    assert.ok(Array.isArray(logs) && logs.length <= 10);
    console.log({ elements: elements.length, pngBytes: png.length, logLines: logs.length });
  }
} finally {
  await session.close();
}
