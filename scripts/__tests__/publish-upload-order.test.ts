import { expect, it } from 'vitest';
import { forEachAfterDependencies } from '../lib/for-each-after-dependencies.js';

const dependencies = new Map([['app', ['core', 'slow']], ['ui', ['core']]]);

it('starts an item as soon as its own dependencies finish, without waiting for unrelated ones', async () => {
  const events: string[] = [];
  let finishSlow!: () => void;
  await forEachAfterDependencies({ items: ['core', 'slow', 'ui', 'app'], dependencies, limit: 4 }, async item => {
    events.push(`start ${item}`);
    if (item === 'slow') await new Promise<void>(resolve => { finishSlow = resolve; });
    if (item === 'ui') finishSlow();
    events.push(`end ${item}`);
  });
  expect(events).toEqual([
    'start core', 'end core', 'start slow', 'start ui', 'end ui', 'end slow', 'start app', 'end app',
  ]);
});

it('never runs more than the limit at once', async () => {
  let active = 0;
  let peak = 0;
  const items = ['a', 'b', 'c', 'd', 'e'];
  await forEachAfterDependencies({ items, dependencies: new Map(), limit: 2 }, async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active -= 1;
  });
  expect(peak).toBe(2);
});

it('holds back dependents of a failure, directly and transitively, and runs everything else', async () => {
  const ran: string[] = [];
  const failure = new Error('refused');
  const result = await forEachAfterDependencies({
    items: ['core', 'slow', 'ui', 'app', 'shell'], dependencies: new Map([...dependencies, ['shell', ['app']]]), limit: 1,
  }, async item => {
    ran.push(item);
    if (item === 'slow') throw failure;
  });
  expect(ran).toEqual(['core', 'slow', 'ui']);
  expect([...result.failures]).toEqual([['slow', failure]]);
  expect(Object.fromEntries(result.held)).toEqual({ app: ['slow'], shell: ['app'] });
});

it('refuses a limit that would run nothing', async () => {
  await expect(forEachAfterDependencies({ items: ['a'], dependencies: new Map(), limit: 0 }, async () => {}))
    .rejects.toThrow(RangeError);
});
