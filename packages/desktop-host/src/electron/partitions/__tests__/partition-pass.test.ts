/** ST-2c.J partition pass and owner-confirmed sign-in removal over in-memory ports. No Electron is loaded. */
import { describe, expect, it } from 'vitest';
import { createPartitionInterlock, createRetirementLedger, listAmbiguousPartitions, listCandidates, removeAmbiguousPartition, runPartitionPass } from '../index.js';
import type { PartitionMaintenance, PartitionPassReport, RetirementRecord } from '../index.js';
import { FakeClock, FakeScheduler, MemoryLock, MESSAGES } from './fakes.js';
import { MemoryDurableJson, PassFs } from './pass-fakes.js';

const PROFILE = '/profile';
const ROOT = '/profile/session/Partitions';
const ASIDE = `${ROOT}/.removing`;
const A = `site-${'a'.repeat(32)}`;
const B = `site-${'b'.repeat(32)}`;
const isManaged = (name: string) => /^site-[0-9a-f]{32}$/.test(name);
const never = { sleep: () => new Promise<void>(() => {}) };
const ticks = async (n = 6) => { for (let i = 0; i < n; i += 1) await new Promise<void>(r => setImmediate(r)); };

function world() {
  const clock = new FakeClock(), scheduler = new FakeScheduler(clock), fs = new PassFs();
  const store = new MemoryDurableJson();
  store.frozen = () => fs.frozen;
  let n = 0, tok = 0;
  const ledger = createRetirementLedger({ profile: PROFILE, durableJson: store, clock, id: () => `r${++n}` });
  fs.tree(ROOT); fs.tree('/sites');
  const w = {
    clock, scheduler, fs, store, ledger, alive: new Set<number>(), tracked: { names: [] as string[], unknown: false },
    lock: new MemoryLock(clock, scheduler), maintained: [] as string[], token: () => `${(++tok).toString(16)}f`,
  };
  return w;
}
type World = ReturnType<typeof world>;

function proc(w: World, pid: number, { invalidates = true } = {}) {
  w.alive.add(pid);
  const interlock = createPartitionInterlock({
    paths: { interlockDir: `${PROFILE}/partition-interlock`, sessionDataDir: `${PROFILE}/session` },
    fs: w.fs, lock: w.lock, clock: w.clock, scheduler: w.scheduler,
    process: { pid, bootId: 'boot-1', hostname: 'host', isAlive: ({ pid: p }) => w.alive.has(p), newToken: () => `${pid.toString(16)}ab` },
    fromPartition: ({ partition }) => ({ partition }), isManaged,
    claimSources: { partitions: [{ name: 'tracked', read: async () => (w.tracked.unknown
      ? { state: 'unknown' as const, reason: 'damaged' } : { state: 'ok' as const, value: [...w.tracked.names] }) }], instances: [] },
    invalidateRetirement: async ({ partition }) => { if (invalidates) w.ledger.invalidate({ partition, reason: 'reacquired' }, {}); },
    openMaintenance: async () => {}, messages: MESSAGES, log: () => {},
  });
  interlock.registerHolder();
  return interlock;
}
function retire(w: World, name = A): RetirementRecord {
  w.fs.tree(`${ROOT}/${name}`, { Cookies: 'jar', 'Cache/x': 'c' });
  return w.ledger.append({ candidate: {
    basis: 'erased', profile: PROFILE, sessionRoot: ROOT, partition: name, subjectId: 's1', subjectDir: `/sites/${name}`,
    dirIdentity: { dev: 1, ino: 5, birthtimeMs: 9 }, parentDir: '/sites', parentDev: 1, eraseVersion: '1.0.0', erasedAt: '2026-11-01T00:00:00.000Z',
  } }, {});
}

async function pass(
  w: World, interlock: ReturnType<typeof proc>,
  scheduler: { sleep(r: { ms: number }): Promise<void> } = never,
  maintenance: PartitionMaintenance = async ({ partition, classification }) => { w.maintained.push(`${classification}:${partition}`); },
): Promise<PartitionPassReport> {
  const reports: PartitionPassReport[] = [];
  const out = await runPartitionPass({
    interlock, ledger: w.ledger, fs: w.fs, root: { isManaged }, scheduler, newToken: w.token,
    maintenance,
    report: ({ report }) => { reports.push(report); },
  });
  const report = out.state === 'finished' ? out.report : await out.done;
  expect(reports).toEqual([report]);
  return report;
}
const record = (w: World) => { const r = w.ledger.readStrict({}, {}); return r.state === 'ok' ? r.records : []; };
const exists = (w: World, p: string) => w.fs.dirs.has(p);
const onAsideRename = (w: World, run: () => Promise<void> | void) => {
  let fired = false;
  w.fs.gate = async (op, target) => { if (!fired && op === 'rename' && target.startsWith(`${ASIDE}/${A}.`)) { fired = true; await run(); } };
};

describe('partition pass', () => {
  it.each(['intent', 'unknown'] as const)('skips tracked maintenance if holders become %s after discovery', async arrival => {
    const w = world(), self = proc(w, 100);
    w.tracked.names = [A];
    w.fs.tree(`${ROOT}/${A}`, { Cookies: 'keep', 'Cache/data': 'keep cache' });
    let fired = false;
    w.fs.gate = async (op, target) => {
      if (fired || op !== 'rename' || !target.endsWith('/target.json') ||
        ![...w.fs.files.values()].some(data => data.includes(`"target":"${A}"`))) return;
      fired = true;
      if (arrival === 'unknown') self.readHoldersStrict = async () => ({ state: 'unknown', reason: 'offline' });
      else {
        proc(w, 200);
        const file = '/profile/partition-interlock/holders/200-c8ab.json';
        const holder = JSON.parse(await w.fs.readFile({ path: file })) as Record<string, unknown>;
        w.fs.writeFileSync({ path: file, data: JSON.stringify({ ...holder, intents: [A], held: [] }) });
      }
    };
    const report = await pass(w, self);
    expect(fired).toBe(true);
    expect(report.kept).toEqual([{ partition: A, reason: 'tracked' }]);
    expect(w.maintained).toEqual([]);
    expect(await w.fs.readFile({ path: `${ROOT}/${A}/Cookies` })).toBe('keep');
    expect(await w.fs.readFile({ path: `${ROOT}/${A}/Cache/data` })).toBe('keep cache');
  });

  it('skips mutation when the separate holder read fails despite readable claims', async () => {
    const w = world(), self = proc(w, 100);
    retire(w);
    self.readHoldersStrict = async () => ({ state: 'unknown', reason: 'offline' });
    expect(await pass(w, self)).toEqual({ result: 'skipped', reason: 'unknown-claims',
      removed: [], cacheCleared: [], restored: [], kept: [], skipped: [] });
    expect(record(w)).toMatchObject([{ state: 'pending', attempts: 0 }]);
    expect(await w.fs.readFile({ path: `${ROOT}/${A}/Cookies` })).toBe('jar');
  });

  it.each(['profile', 'sessionRoot'] as const)('invalidates retirement proof for a different %s', async field => {
    const w = world(), rec = retire(w);
    w.store.value = { v: 1, profile: PROFILE, records: [{ ...rec, [field]: '/different' }] };
    const report = await pass(w, proc(w, 100));
    expect(report.kept).toEqual([{ partition: A, reason: 'profile-mismatch' }]);
    expect(report.removed).toEqual([]);
    expect(record(w)).toMatchObject([{ state: 'invalidated', lastReason: 'profile-mismatch' }]);
    expect(await w.fs.readFile({ path: `${ROOT}/${A}/Cookies` })).toBe('jar');
  });

  it('invalidates an interrupted owner removal without treating it as erase proof', async () => {
    const w = world();
    w.fs.tree(`${ROOT}/${A}`, { Cookies: 'keep' });
    w.ledger.append({ candidate: { basis: 'owner-dialog', profile: PROFILE, sessionRoot: ROOT, partition: A } });
    const report = await pass(w, proc(w, 100));
    expect(report.kept).toEqual([{ partition: A, reason: 'owner-interrupted' }]);
    expect(record(w)).toMatchObject([{ state: 'invalidated', lastReason: 'owner-interrupted' }]);
    expect(await w.fs.readFile({ path: `${ROOT}/${A}/Cookies` })).toBe('keep');
  });

  it('keeps retirement pending when the erased subject cannot be statted', async () => {
    const w = world();
    retire(w);
    w.fs.fault = (op, target) => op === 'lstat' && target === `/sites/${A}` ? 'EACCES' : undefined;
    const report = await pass(w, proc(w, 100));
    expect(report.kept).toEqual([{ partition: A, reason: 'absence-uncertain' }]);
    expect(record(w)).toMatchObject([{ state: 'pending', lastReason: 'absence-uncertain' }]);
    expect(await w.fs.readFile({ path: `${ROOT}/${A}/Cookies` })).toBe('jar');
  });

  it('stops retirement when claims become unknown after publishing the target', async () => {
    const w = world(), self = proc(w, 100);
    retire(w);
    w.fs.gate = async (op, target) => {
      if (op === 'rename' && target.endsWith('/target.json')) {
        const pending = [...w.fs.files.values()].some(data => data.includes(`"target":"${A}"`));
        if (pending) w.tracked.unknown = true;
      }
    };
    const report = await pass(w, self);
    expect(report.kept).toEqual([{ partition: A, reason: 'unknown-claims' }]);
    expect(report.removed).toEqual([]);
    expect(await w.fs.readFile({ path: `${ROOT}/${A}/Cookies` })).toBe('jar');
  });

  it('restores after post-rename holder reads become unreadable', async () => {
    const w = world(), self = proc(w, 100);
    retire(w);
    const read = w.fs.readdir.bind(w.fs);
    onAsideRename(w, () => {
      w.fs.readdir = async input => {
        if (input.path.endsWith('/holders')) throw new Error('holder read offline');
        return read(input);
      };
    });
    // Strict holder reads fail closed, so this is a fresh unknown-claims verdict.
    const report = await pass(w, self);
    expect(report.kept).toEqual([{ partition: A, reason: 'unknown-claims' }]);
    expect(report.restored).toEqual([A]);
    expect(await w.fs.readFile({ path: `${ROOT}/${A}/Cookies` })).toBe('jar');
  });

  it('keeps ambiguous and tracked data untouched while another instance is live', async () => {
    const w = world(), self = proc(w, 100);
    proc(w, 200);
    w.tracked.names = [A];
    w.fs.tree(`${ROOT}/${A}`, { Cookies: 'tracked', 'Cache/data': 'tracked cache' });
    w.fs.tree(`${ROOT}/${B}`, { Cookies: 'ambiguous', 'Cache/data': 'ambiguous cache' });
    const report = await pass(w, self);
    expect(report.kept).toEqual([{ partition: A, reason: 'tracked' }, { partition: B, reason: 'other-instance' }]);
    expect(report.cacheCleared).toEqual([]);
    expect(w.maintained).toEqual([]);
    expect(await w.fs.readFile({ path: `${ROOT}/${A}/Cache/data` })).toBe('tracked cache');
    expect(await w.fs.readFile({ path: `${ROOT}/${B}/Cache/data` })).toBe('ambiguous cache');
  });

  it('skips busy ambiguous caches and still clears a second cache without deleting sign-ins', async () => {
    const w = world();
    w.fs.tree(`${ROOT}/${B}`, { Cookies: 'jar', 'Cache/data': 'busy cache', 'Code Cache/js': 'old code' });
    w.fs.fault = (op, target) => op === 'rename' && target.includes(`${B}.Cache.`) ? 'EBUSY' : undefined;
    const report = await pass(w, proc(w, 100));
    expect(report.skipped).toEqual([{ name: `${B}/Cache`, reason: 'busy' }]);
    expect(report.cacheCleared).toEqual([B]);
    expect(await w.fs.readFile({ path: `${ROOT}/${B}/Cache/data` })).toBe('busy cache');
    expect(await w.fs.readFile({ path: `${ROOT}/${B}/Cookies` })).toBe('jar');
    expect(w.fs.dirs.has(`${ROOT}/${B}/Code Cache`)).toBe(false);
  });

  it('protects ambiguous caches when a claim appears after discovery', async () => {
    const w = world(), self = proc(w, 100);
    w.fs.tree(`${ROOT}/${B}`, { Cookies: 'jar', 'Cache/data': 'keep' });
    w.fs.gate = async (op, target) => {
      if (op === 'rename' && target.endsWith('/target.json') &&
        [...w.fs.files.values()].some(data => data.includes(`"target":"${B}"`))) w.tracked.names = [B];
    };
    const report = await pass(w, self);
    expect(report.kept).toEqual([{ partition: B, reason: 'held' }]);
    expect(report.cacheCleared).toEqual([]);
    expect(await w.fs.readFile({ path: `${ROOT}/${B}/Cache/data` })).toBe('keep');
  });

  it('sweeps only cache asides and exact committed identities and retains failed deletions for retry', async () => {
    const w = world(), rec = retire(w);
    const committed = `${A}.a1`, cache = `${B}.Cache.b2`, unrelated = 'unmanaged.Cache.c3';
    w.ledger.transition({ id: rec.id, from: 'pending', to: 'pending', asideIdentity: committed });
    w.ledger.transition({ id: rec.id, from: 'pending', to: 'removed', asideIdentity: committed });
    await w.fs.rm({ path: `${ROOT}/${A}` });
    w.fs.tree(`${ASIDE}/${committed}`, { Cookies: 'old jar' });
    w.fs.tree(`${ASIDE}/${cache}`, { x: 'old cache' });
    w.fs.tree(`${ASIDE}/${unrelated}`, { x: 'unowned' });
    w.fs.fault = (op, target) => op === 'rm' && target.endsWith(cache) ? 'EPERM' : undefined;
    const self = proc(w, 100), report = await pass(w, self);
    expect(report.skipped).toEqual([
      { name: unrelated, reason: 'unknown-aside' }, { name: cache, reason: 'delete-failed (EPERM)' },
    ]);
    expect(await w.fs.readdir({ path: ASIDE })).toEqual([cache, unrelated]);
    expect(await w.fs.readFile({ path: `${ASIDE}/${cache}/x` })).toBe('old cache');
    expect(await w.fs.readFile({ path: `${ASIDE}/${unrelated}/x` })).toBe('unowned');
    w.fs.fault = () => undefined;
    expect((await pass(w, self)).skipped).toEqual([{ name: unrelated, reason: 'unknown-aside' }]);
    expect(await w.fs.readdir({ path: ASIDE })).toEqual([unrelated]);
  });

  it('reports an unreadable aside directory while retaining uncommitted data', async () => {
    const w = world();
    w.fs.tree(`${ASIDE}/${A}.abc`, { Cookies: 'keep' });
    w.fs.failReaddir.add(ASIDE);
    const report = await pass(w, proc(w, 100));
    expect(report.skipped).toEqual([{ name: '.removing', reason: 'unreadable' }]);
    expect(await w.fs.readFile({ path: `${ASIDE}/${A}.abc/Cookies` })).toBe('keep');
  });

  it.each(['absent', 'unknown', 'unreadable-list'] as const)('handles %s partition roots without mutation', async scenario => {
    const w = world(), self = proc(w, 100);
    if (scenario === 'absent') await w.fs.rm({ path: ROOT });
    else if (scenario === 'unknown') w.fs.realpath = async () => { throw new Error('offline'); };
    else w.fs.failReaddir.add(ROOT);
    const report = await pass(w, self);
    expect(report).toEqual({
      result: scenario === 'absent' ? 'done' : 'skipped',
      ...(scenario === 'absent' ? {} : { reason: 'unknown-root' }),
      removed: [], cacheCleared: [], restored: [], kept: [], skipped: [],
    });
    expect(w.maintained).toEqual([]);
  });

  it('reports a refused writer and does not mutate partitions', async () => {
    const w = world(), self = proc(w, 100);
    retire(w);
    self.withPartitionWriter = async () => ({ state: 'skipped', reason: 'writer-busy' });
    expect(await pass(w, self)).toEqual({ result: 'skipped', reason: 'writer-busy',
      removed: [], cacheCleared: [], restored: [], kept: [], skipped: [] });
    expect(await w.fs.readFile({ path: `${ROOT}/${A}/Cookies` })).toBe('jar');
  });

  it('holds a recovered whole aside separately when a newer partition occupies its name', async () => {
    const w = world(), self = proc(w, 100);
    w.tracked.names = [A];
    const aside = `${A}.ab12`;
    const held = `hold-${aside}`;
    w.fs.tree(`${ASIDE}/${aside}`, { Cookies: 'older sign-in' });
    w.fs.tree(`${ROOT}/${A}`, { Cookies: 'current sign-in' });

    const report = await pass(w, self);
    expect(report.restored).toEqual([]);
    expect(report.skipped).toEqual([{ name: held, reason: 'hold' }]);
    expect(await w.fs.readdir({ path: ASIDE })).toEqual([held]);
    expect(await w.fs.readFile({ path: `${ASIDE}/${held}/Cookies` })).toBe('older sign-in');
    expect(await w.fs.readFile({ path: `${ROOT}/${A}/Cookies` })).toBe('current sign-in');
  });

  it('reports one partition maintenance failure and still maintains the next tracked partition', async () => {
    const w = world(), self = proc(w, 100);
    w.tracked.names = [A, B];
    w.fs.tree(`${ROOT}/${A}`);
    w.fs.tree(`${ROOT}/${B}`);
    const received: object[] = [];
    const report = await pass(w, self, never, async ({ partition, path, classification }) => {
      received.push({ partition, path, classification });
      if (partition === A) throw Object.assign(new Error('cannot read cache'), { code: 'EIO' });
      await w.fs.writeFile({ path: `${path}/maintenance-result`, data: 'cleared' });
    });
    expect(received).toEqual([
      { partition: A, path: `${ROOT}/${A}`, classification: 'tracked' },
      { partition: B, path: `${ROOT}/${B}`, classification: 'tracked' },
    ]);
    expect(report.result).toBe('done');
    expect(report.skipped).toEqual([{ name: A, reason: 'maintenance-failed (EIO)' }]);
    expect(await w.fs.readFile({ path: `${ROOT}/${B}/maintenance-result` })).toBe('cleared');
  });

  it('reports an unreadable retirement ledger and retains sign-ins while clearing cache', async () => {
    const w = world(), self = proc(w, 100);
    retire(w);
    w.store.raw = { state: 'unreadable', text: '{"v":1,' };
    const report = await pass(w, self);
    expect(report).toMatchObject({
      result: 'done',
      removed: [],
      cacheCleared: [A],
      skipped: [{ name: 'ledger', reason: 'ledger unreadable' }],
    });
    expect(await w.fs.readdir({ path: `${ROOT}/${A}` })).toEqual(['Cookies']);
    expect(await w.fs.readFile({ path: `${ROOT}/${A}/Cookies` })).toBe('jar');
  });

  it('T-2c.1 retired partition removed only when all four checks pass', async () => {
    const scenarios: Array<[string, (w: World, self: ReturnType<typeof proc>) => Promise<void> | void]> = [
      ['other-instance', w => { proc(w, 200); }],
      ['tracked', w => { w.tracked.names = [A]; }],
      ['absence-uncertain', w => { w.fs.devs.set('/sites', 9); }],
      ['held', async (_w, self) => { await self.acquireSiteSession({ partition: `persist:${A}`, subjectDir: `/sites/${A}` }); }],
    ];
    for (const [reason, setup] of scenarios) {
      const w = world(), self = proc(w, 100, { invalidates: false });
      retire(w);
      await setup(w, self);
      const report = await pass(w, self);
      expect(report.kept).toContainEqual({ partition: A, reason });
      expect(w.fs.files.get(`${ROOT}/${A}/Cookies`)).toBe('jar');
      expect(record(w)[0]).toMatchObject({ state: 'pending', lastReason: reason });
    }
    const w = world();
    retire(w);
    const report = await pass(w, proc(w, 100));
    expect(report).toMatchObject({ result: 'done', removed: [A] });
    expect(exists(w, `${ROOT}/${A}`)).toBe(false);
    expect(await w.fs.readdir({ path: ASIDE })).toEqual([]);
    expect(record(w)[0]).toMatchObject({ state: 'removed' });
  });

  it('T-2c.2 sibling starting during a sweep keeps its partition', async () => {
    const w = world(), self = proc(w, 100);
    retire(w);
    let acquired: Promise<unknown> = Promise.resolve();
    onAsideRename(w, async () => {
      acquired = proc(w, 200).acquireSiteSession({ partition: `persist:${A}`, subjectDir: `/sites/${A}` });
      await ticks();
    });
    const report = await pass(w, self);
    expect(report.removed).toEqual([]);
    expect(w.fs.files.get(`${ROOT}/${A}/Cookies`)).toBe('jar');
    await expect(acquired).resolves.toMatchObject({ state: 'held' });
  });

  it('T-2c.3 add/open during discovery keeps the partition', async () => {
    const w = world(), self = proc(w, 100);
    retire(w);
    onAsideRename(w, () => { w.tracked.names = [A]; });
    const report = await pass(w, self);
    expect(report.removed).toEqual([]);
    expect(w.fs.files.get(`${ROOT}/${A}/Cookies`)).toBe('jar');
    expect(record(w)[0]).toMatchObject({ state: 'pending', lastReason: 'tracked' });
    expect(await w.fs.readdir({ path: ASIDE })).toEqual([]);
  });

  it('T-2c.4 same path re-created → partition kept and record invalidated', async () => {
    const w = world();
    retire(w);
    w.fs.tree(`/sites/${A}`);
    const report = await pass(w, proc(w, 100));
    expect(report.kept).toContainEqual({ partition: A, reason: 'site-exists' });
    expect(w.fs.files.get(`${ROOT}/${A}/Cookies`)).toBe('jar');
    expect(record(w)[0]).toMatchObject({ state: 'invalidated', lastReason: 'site-exists' });
  });

  it('T-2c.5 later occupant of the same path never inherits an actionable record', async () => {
    const w = world(), self = proc(w, 100);
    retire(w);
    w.fs.tree(`/sites/${A}`);
    await pass(w, self);
    await w.fs.rm({ path: `/sites/${A}` });
    const report = await pass(w, self);
    expect(report.removed).toEqual([]);
    expect(w.fs.files.get(`${ROOT}/${A}/Cookies`)).toBe('jar');
    expect(record(w).map(r => r.state)).toEqual(['invalidated']);
    expect(w.ledger.transition({ id: 'r1', from: 'invalidated', to: 'pending' }, {})).toMatchObject({ state: 'illegal' });
  });

  it('T-2c.6 ambiguous partition keeps Cookies', async () => {
    const w = world();
    const keep = { Cookies: 'jar', 'Local Storage/leveldb/1': 'ls', 'IndexedDB/x/1': 'idb', 'Service Worker/s': 'sw' };
    w.fs.tree(`${ROOT}/${B}`, { ...keep, 'Cache/data': 'c', 'Code Cache/js/1': 'cc' });
    const report = await pass(w, proc(w, 100));
    expect(report.cacheCleared).toEqual([B]);
    for (const [name, data] of Object.entries(keep)) expect(w.fs.files.get(`${ROOT}/${B}/${name}`)).toBe(data);
    expect(exists(w, `${ROOT}/${B}/Cache`) || exists(w, `${ROOT}/${B}/Code Cache`)).toBe(false);
    expect(await w.fs.readdir({ path: ASIDE })).toEqual([]);
    expect(w.maintained).toEqual([`ambiguous:${B}`]);
  });

  it('T-2c.7 damaged tracked list ⇒ pass skipped', async () => {
    const w = world();
    retire(w);
    w.fs.tree(`${ROOT}/${B}`, { Cookies: 'jar', 'Cache/data': 'c' });
    w.tracked.unknown = true;
    const report = await pass(w, proc(w, 100));
    expect(report).toMatchObject({ result: 'skipped', reason: 'unknown-claims', removed: [], cacheCleared: [] });
    expect(w.fs.files.get(`${ROOT}/${A}/Cookies`)).toBe('jar');
    expect(w.fs.files.get(`${ROOT}/${B}/Cache/data`)).toBe('c');
    expect(record(w)[0]).toMatchObject({ state: 'pending', attempts: 0 });
  });

  it('T-2c.8 crash after rename before commit restores the partition next start', async () => {
    const w = world();
    retire(w);
    let armed = false;
    w.fs.fault = (op, target) => {
      if (armed) { w.fs.frozen = true; return 'EIO'; }
      if (op === 'rename' && target.startsWith(`${ASIDE}/${A}.`)) armed = true;
      return undefined;
    };
    await pass(w, proc(w, 100));
    expect(exists(w, `${ROOT}/${A}`)).toBe(false);
    expect(record(w)[0]).toMatchObject({ state: 'pending' });
    w.fs.frozen = false; w.fs.fault = () => undefined; w.alive.delete(100);
    w.tracked.names = [A];
    const report = await pass(w, proc(w, 101));
    expect(report.restored).toEqual([A]);
    expect(w.fs.files.get(`${ROOT}/${A}/Cookies`)).toBe('jar');
    expect(await w.fs.readdir({ path: ASIDE })).toEqual([]);
  });

  it('T-2c.9 unmounted parent volume ⇒ kept', async () => {
    const w = world();
    retire(w);
    await w.fs.rm({ path: '/sites' });
    const report = await pass(w, proc(w, 100));
    expect(report.kept).toContainEqual({ partition: A, reason: 'absence-uncertain' });
    expect(w.fs.files.get(`${ROOT}/${A}/Cookies`)).toBe('jar');
  });

  it('fault: a failed ledger transition before the rename leaves the partition in place', async () => {
    const w = world();
    retire(w);
    w.store.failWrite = v => JSON.stringify(v).includes('"lastReason":"renaming"');
    const report = await pass(w, proc(w, 100));
    expect(report.kept).toContainEqual({ partition: A, reason: 'ledger-unavailable' });
    expect(w.fs.files.get(`${ROOT}/${A}/Cookies`)).toBe('jar');
  });

  it('fault: a failed commit restores the partition in the same pass', async () => {
    const w = world();
    retire(w);
    w.store.failWrite = v => JSON.stringify(v).includes('"state":"removed"');
    const report = await pass(w, proc(w, 100));
    expect(report.removed).toEqual([]);
    expect(w.fs.files.get(`${ROOT}/${A}/Cookies`)).toBe('jar');
    expect(record(w)[0]).toMatchObject({ state: 'pending' });
  });

  it('fault: a busy aside rename keeps the record pending', async () => {
    const w = world();
    retire(w);
    w.fs.fault = (op, target) => (op === 'rename' && target.startsWith(`${ASIDE}/${A}.`) ? 'EBUSY' : undefined);
    const report = await pass(w, proc(w, 100));
    expect(report.kept).toContainEqual({ partition: A, reason: 'busy' });
    expect(record(w)[0]).toMatchObject({ state: 'pending', lastReason: 'busy' });
    expect(w.fs.files.get(`${ROOT}/${A}/Cookies`)).toBe('jar');
  });

  it('fault: a failed restore rename leaves the aside for the next start to restore', async () => {
    const w = world(), self = proc(w, 100);
    retire(w);
    onAsideRename(w, () => { w.tracked.names = [A]; });
    w.fs.fault = (op, target) => (op === 'rename' && target === `${ROOT}/${A}` ? 'EPERM' : undefined);
    await pass(w, self);
    expect(exists(w, `${ROOT}/${A}`)).toBe(false);
    w.fs.fault = () => undefined;
    const report = await pass(w, self);
    expect(report.restored).toEqual([A]);
    expect(w.fs.files.get(`${ROOT}/${A}/Cookies`)).toBe('jar');
  });

  it('fault: a failed target write stops the pass before anything moves', async () => {
    const w = world();
    retire(w);
    w.fs.fault = (op, _t, data) => (op === 'write' && data?.includes(`"target":"${A}"`) ? 'EIO' : undefined);
    const report = await pass(w, proc(w, 100));
    expect(report.result).toBe('failed');
    expect(w.fs.files.get(`${ROOT}/${A}/Cookies`)).toBe('jar');
    expect(record(w)[0]).toMatchObject({ state: 'pending' });
  });

  it('never deletes an unknown or invalidated whole aside by its name', async () => {
    const w = world();
    w.fs.tree(`${ASIDE}/${B}.abc`, { Cookies: 'jar' });
    w.fs.tree(`${ASIDE}/stray`, { x: '1' });
    w.fs.tree(`${ASIDE}/hold-${A}.1f`, { Cookies: 'held' });
    const report = await pass(w, proc(w, 100));
    expect(report.restored).toEqual([B]);
    expect(w.fs.files.get(`${ROOT}/${B}/Cookies`)).toBe('jar');
    expect(w.fs.files.get(`${ASIDE}/stray/x`)).toBe('1');
    expect(w.fs.files.get(`${ASIDE}/hold-${A}.1f/Cookies`)).toBe('held');
  });

  it('returns within the budget and keeps working in the background', async () => {
    const w = world();
    retire(w);
    const out = await runPartitionPass({
      interlock: proc(w, 100), ledger: w.ledger, fs: w.fs, root: { isManaged }, newToken: w.token,
      scheduler: { sleep: async () => {} }, maintenance: async () => {}, report: () => {},
    }, { budgetMs: 1 });
    expect(out.state).toBe('continuing');
    if (out.state === 'continuing') await expect(out.done).resolves.toMatchObject({ removed: [A] });
  });
});

describe('owner-confirmed sign-in removal', () => {
  const confirmation = { partition: B, confirmed: true as const, evidence: 'owner-dialog' as const };
  const remove = (w: World, interlock: ReturnType<typeof proc>, c: unknown) => removeAmbiguousPartition({
    partition: `persist:${B}`, interlock, ledger: w.ledger, fs: w.fs, root: { isManaged }, newToken: w.token,
    confirmation: c as typeof confirmation,
  });

  it('refuses an unmanaged name even with matching owner confirmation', async () => {
    const w = world(), self = proc(w, 100);
    w.fs.tree(`${ROOT}/unmanaged`, { Cookies: 'keep' });
    expect(await removeAmbiguousPartition({ partition: 'persist:unmanaged', interlock: self,
      ledger: w.ledger, fs: w.fs, root: { isManaged }, newToken: w.token,
      confirmation: { partition: 'unmanaged', confirmed: true, evidence: 'owner-dialog' },
    })).toEqual({ state: 'refused', reason: 'not-managed' });
    expect(await w.fs.readFile({ path: `${ROOT}/unmanaged/Cookies` })).toBe('keep');
    expect(record(w)).toEqual([]);
  });

  it.each(['root-absent', 'root-unknown', 'list-unknown', 'missing', 'ledger-unknown', 'sibling'] as const)
  ('keeps sign-ins safely for %s before recording a removal', async scenario => {
    const w = world(), self = proc(w, 100);
    w.fs.tree(`${ROOT}/${B}`, { Cookies: 'keep' });
    if (scenario === 'root-absent') await w.fs.rm({ path: ROOT });
    if (scenario === 'root-unknown') w.fs.realpath = async () => { throw new Error('offline'); };
    if (scenario === 'list-unknown') w.fs.failReaddir.add(ROOT);
    if (scenario === 'missing') await w.fs.rm({ path: `${ROOT}/${B}` });
    if (scenario === 'ledger-unknown') w.store.raw = { state: 'unreadable', text: 'broken' };
    if (scenario === 'sibling') proc(w, 200);
    const reason = scenario === 'root-absent' || scenario === 'missing' ? 'missing'
      : scenario === 'sibling' ? 'busy' : 'unknown';
    expect(await remove(w, self, confirmation)).toEqual({ state: 'kept', reason });
    if (scenario !== 'root-absent' && scenario !== 'missing')
      expect(await w.fs.readFile({ path: `${ROOT}/${B}/Cookies` })).toBe('keep');
    expect(w.store.value).toBeUndefined();
  });

  it.each(['unknown', 'tracked', 'sibling'] as const)('rechecks %s claims after fencing and before appending', async arrival => {
    const w = world(), self = proc(w, 100);
    w.fs.tree(`${ROOT}/${B}`, { Cookies: 'keep' });
    let fired = false;
    w.fs.gate = async (op, target) => {
      if (fired || op !== 'rename' || !target.endsWith('/target.json') ||
        ![...w.fs.files.values()].some(data => data.includes(`"target":"${B}"`))) return;
      fired = true;
      if (arrival === 'unknown') w.tracked.unknown = true;
      if (arrival === 'tracked') w.tracked.names = [B];
      if (arrival === 'sibling') proc(w, 200);
    };
    expect(await remove(w, self, confirmation))
      .toEqual({ state: 'kept', reason: arrival === 'unknown' ? 'unknown' : 'protected' });
    expect(fired).toBe(true);
    expect(record(w)).toEqual([]);
    expect(await w.fs.readFile({ path: `${ROOT}/${B}/Cookies` })).toBe('keep');
  });

  it.each(['ledger', 'rename', 'commit'] as const)('keeps manual removal safe after %s failure', async failure => {
    const w = world(), self = proc(w, 100);
    w.fs.tree(`${ROOT}/${B}`, { Cookies: 'keep' });
    if (failure === 'ledger') w.store.failWrite = value => JSON.stringify(value).includes('"lastReason":"renaming"');
    if (failure === 'commit') w.store.failWrite = value => JSON.stringify(value).includes('"state":"removed"');
    if (failure === 'rename') w.fs.fault = (op, target) => op === 'rename' && target.startsWith(`${ASIDE}/${B}.`) ? 'EBUSY' : undefined;
    expect(await remove(w, self, confirmation))
      .toEqual({ state: 'kept', reason: failure === 'ledger' ? 'unknown' : failure === 'rename' ? 'busy' : 'protected' });
    expect(await w.fs.readFile({ path: `${ROOT}/${B}/Cookies` })).toBe('keep');
    expect(record(w)).toMatchObject([{ basis: 'owner-dialog', state: 'pending' }]);
  });

  it('reports writer refusal and writer failure before commit without deleting sign-ins', async () => {
    const w = world(), self = proc(w, 100);
    w.fs.tree(`${ROOT}/${B}`, { Cookies: 'keep' });
    self.withPartitionWriter = async () => ({ state: 'skipped', reason: 'writer-busy' });
    expect(await remove(w, self, confirmation)).toEqual({ state: 'kept', reason: 'busy' });
    self.withPartitionWriter = async () => { throw new Error('writer failed'); };
    expect(await remove(w, self, confirmation)).toEqual({ state: 'kept', reason: 'unknown' });
    expect(await w.fs.readFile({ path: `${ROOT}/${B}/Cookies` })).toBe('keep');
    expect(record(w)).toEqual([]);
  });

  it('deletes a committed aside even when the writer rejects after the commit', async () => {
    const w = world(), self = proc(w, 100);
    w.fs.tree(`${ROOT}/${B}`, { Cookies: 'remove' });
    const writer = self.withPartitionWriter;
    self.withPartitionWriter = async ({ run }) => {
      await writer({ run });
      throw new Error('post-commit release failure');
    };
    expect(await remove(w, self, confirmation)).toEqual({ state: 'removed' });
    expect(w.fs.dirs.has(`${ROOT}/${B}`)).toBe(false);
    expect(await w.fs.readdir({ path: ASIDE })).toEqual([]);
    expect(record(w)).toMatchObject([{ state: 'removed', partition: B }]);
  });

  it('restores sign-ins if a post-rename claim adapter rejects', async () => {
    const w = world(), self = proc(w, 100);
    w.fs.tree(`${ROOT}/${B}`, { Cookies: 'keep' });
    const writer = self.withPartitionWriter;
    let reads = 0;
    self.withPartitionWriter = ({ run }) => writer({ run: ctx => run({ ...ctx, readClaims: async () => {
      if (++reads === 3) throw new Error('claim adapter offline');
      return ctx.readClaims();
    } }) });
    expect(await remove(w, self, confirmation)).toEqual({ state: 'kept', reason: 'protected' });
    expect(reads).toBe(3);
    expect(await w.fs.readFile({ path: `${ROOT}/${B}/Cookies` })).toBe('keep');
    expect(await w.fs.readdir({ path: ASIDE })).toEqual([]);
    expect(record(w)).toMatchObject([{ state: 'pending', lastReason: 'renaming' }]);
  });

  it('a pending automatic retirement cannot be manually removed', async () => {
    const w = world(), self = proc(w, 100);
    const pending = retire(w, B);
    const before = w.ledger.readStrict({}, {});
    expect(await listAmbiguousPartitions({
      readRoot: async () => ({ state: 'ok', root: ROOT }),
      list: ({ root }) => listCandidates({ root, fs: w.fs, isManaged }),
      readClaims: async () => ({ state: 'ok', claimed: [], otherInstances: [] }),
      readLedger: () => w.ledger.readStrict({}, {}),
    })).toEqual({ state: 'ok', candidates: [] });
    expect(await remove(w, self, confirmation)).toEqual({ state: 'kept', reason: 'protected' });
    expect(w.fs.files.get(`${ROOT}/${B}/Cookies`)).toBe('jar');
    expect(w.ledger.readStrict({}, {})).toEqual(before);
    expect(record(w)).toEqual([pending]);
  });

  it('holder or sibling appearing after confirmation keeps the partition', async () => {
    for (const arrival of ['holder', 'sibling', 'tracked']) {
      const w = world(), self = proc(w, 100);
      const bytes = { Cookies: 'jar', 'Local Storage/leveldb/1': 'local', 'IndexedDB/x/1': 'indexed' };
      w.fs.tree(`${ROOT}/${B}`, bytes);
      let acquired: Promise<unknown> = Promise.resolve();
      let fired = false;
      w.fs.gate = async (op, target) => {
        if (fired || op !== 'rename' || !target.startsWith(`${ASIDE}/${B}.`)) return;
        fired = true;
        if (arrival === 'tracked') w.tracked.names = [B];
        else {
          const sibling = proc(w, 200, { invalidates: false });
          if (arrival === 'holder') {
            acquired = sibling.acquireSiteSession({ partition: `persist:${B}`, subjectDir: '/sites/b' });
            await ticks();
          }
        }
      };
      expect(await remove(w, self, confirmation)).toEqual({ state: 'kept', reason: 'protected' });
      for (const [name, value] of Object.entries(bytes)) expect(w.fs.files.get(`${ROOT}/${B}/${name}`)).toBe(value);
      expect(await w.fs.readdir({ path: ASIDE })).toEqual([]);
      expect(record(w)[0]).toMatchObject({ basis: 'owner-dialog', state: 'invalidated' });
      if (arrival === 'holder') await expect(acquired).resolves.toMatchObject({ state: 'held' });
    }
  });

  it('manual sign-in removal without confirmation is refused', async () => {
    const w = world(), self = proc(w, 100);
    w.fs.tree(`${ROOT}/${B}`, { Cookies: 'jar' });
    for (const c of [undefined, { ...confirmation, confirmed: false }, { ...confirmation, evidence: 'auto' }, { ...confirmation, partition: A }]) {
      expect(await remove(w, self, c)).toEqual({ state: 'refused', reason: 'unconfirmed' });
    }
    expect(w.fs.files.get(`${ROOT}/${B}/Cookies`)).toBe('jar');
    expect(record(w)).toEqual([]);
    expect(await remove(w, self, confirmation)).toEqual({ state: 'removed' });
    expect(exists(w, `${ROOT}/${B}`)).toBe(false);
    expect(record(w)[0]).toMatchObject({ basis: 'owner-dialog', state: 'removed', partition: B });
  });

  it('holder appearing after confirm keeps the partition', async () => {
    const w = world(), self = proc(w, 100);
    w.fs.tree(`${ROOT}/${B}`, { Cookies: 'jar' });
    let acquired: Promise<unknown> = Promise.resolve();
    let fired = false;
    w.fs.gate = async (op, target) => {
      if (fired || op !== 'rename' || !target.startsWith(`${ASIDE}/${B}.`)) return;
      fired = true;
      acquired = proc(w, 200, { invalidates: false }).acquireSiteSession({ partition: `persist:${B}`, subjectDir: '/sites/b' });
      await ticks();
    };
    expect(await remove(w, self, confirmation)).toEqual({ state: 'kept', reason: 'protected' });
    expect(w.fs.files.get(`${ROOT}/${B}/Cookies`)).toBe('jar');
    expect(record(w)[0]).toMatchObject({ basis: 'owner-dialog', state: 'invalidated' });
    await expect(acquired).resolves.toMatchObject({ state: 'held' });
  });

  it('refuses while the partition is claimed or claims are unknown', async () => {
    const w = world(), self = proc(w, 100);
    w.fs.tree(`${ROOT}/${B}`, { Cookies: 'jar' });
    w.tracked.names = [B];
    expect(await remove(w, self, confirmation)).toEqual({ state: 'kept', reason: 'protected' });
    w.tracked = { names: [], unknown: true };
    expect(await remove(w, self, confirmation)).toEqual({ state: 'kept', reason: 'unknown' });
    expect(w.fs.files.get(`${ROOT}/${B}/Cookies`)).toBe('jar');
  });
});
