import { describe, expect, it, vi } from 'vitest';
import type { RunawayCallKind, RunawaySettings, RunawaySubject } from '@jini-ai/core/contracts/observability-module';
import { createRunawayWatch } from '../runaway/watch.js';

const MINUTE = 60_000;
/** Calls in a minute. */
const LOUD = 240;
const KINDS: Record<string, RunawayCallKind> = { load: 'operation', save: 'db_write' };
const label = (subject: RunawaySubject): string => ('name' in subject ? `${subject.cause}:${subject.name}` : subject.cause);
const loop = (name: string): RunawaySubject => ({ cause: 'repeat', kind: KINDS[name] ?? 'request', name });

interface Load { calls?: Record<string, number>; cpu?: number | null; freezes?: number }

/** A watch on a fake clock. `log` lists what the sink was told, with the minute it was told at. */
function setup(settings: Partial<RunawaySettings> = {}) {
  const start = new Date(2026, 2, 10, 8).getTime();
  let time = start;
  const log: string[] = [];
  const add = (entry: string): void => { log.push(`${(time - start) / MINUTE} ${entry}`); };
  const watch = createRunawayWatch({
    now: () => time,
    sink: {
      show: ({ warning }) => add(`show ${label(warning)}`),
      interrupt: ({ warnings }) => add(`interrupt ${warnings.map(label).join(' ')}`),
      end: ({ subject }) => add(`end ${label(subject)}`),
    },
  }, { settings });
  function run(minutes: number, { calls = {}, cpu = 0, freezes = 0 }: Load = {}): void {
    for (let minute = 0; minute < minutes; minute++) {
      for (const [name, count] of Object.entries(calls)) watch.count({ kind: KINDS[name] ?? 'request', name, calls: count });
      for (let freeze = 0; freeze < freezes; freeze++) watch.freeze({});
      time += MINUTE;
      watch.tick({ cpuCores: cpu });
    }
  }
  const sleep = (minutes: number): void => { time += minutes * MINUTE; watch.tick({ cpuCores: 0 }); };
  return { watch, log, run, sleep };
}

describe('createRunawayWatch', () => {
  it('interrupts straight away when a repeat and a busy processor hold together', () => {
    const { log, run } = setup();
    run(120, { calls: { list: 660 }, cpu: 0.9, freezes: 1 });
    expect(log).toEqual(['13 show cpu', '15 show repeat:list', '15 interrupt cpu repeat:list', '20 show freezes']);
  });

  it('only shows a repeat on its own until it has lasted 30 minutes', () => {
    const { log, run } = setup();
    run(120, { calls: { list: LOUD } });
    expect(log).toEqual(['15 show repeat:list', '45 interrupt repeat:list']);
  });

  it('counts a request, an operation and a write repeating together as one cause', () => {
    const { log, run } = setup();
    run(60, { calls: { list: LOUD, load: LOUD, save: LOUD } });
    expect(log).toEqual([
      '15 show repeat:list', '15 show repeat:load', '15 show repeat:save',
      '45 interrupt repeat:list repeat:load repeat:save',
    ]);
  });

  it('only shows later warnings while one that was interrupted for still holds', () => {
    const { log, run } = setup();
    run(20, { calls: { list: LOUD }, cpu: 0.9 });
    run(60, { calls: { list: LOUD, save: LOUD }, cpu: 0.9 });
    run(10, { calls: { save: LOUD } });
    expect(log).toEqual([
      '13 show cpu', '15 show repeat:list', '15 interrupt cpu repeat:list', '35 show repeat:save',
      '85 end cpu', '85 end repeat:list', '85 interrupt repeat:save',
    ]);
  });

  it('ends a warning only after 5 quiet minutes in a row', () => {
    const { log, run } = setup();
    const loud = { calls: { list: LOUD } };
    run(20, loud);
    run(4);
    run(1, loud);
    run(4);
    expect(log).toEqual(['15 show repeat:list']);
    run(1);
    expect(log).toEqual(['15 show repeat:list', '30 end repeat:list']);
  });

  it('still interrupts once for a loop that paused long enough to end', () => {
    const { log, run } = setup();
    const loud = { calls: { list: LOUD } };
    run(20, loud);
    run(5);
    run(60, loud);
    const told = ['15 show repeat:list', '25 end repeat:list', '70 interrupt repeat:list'];
    expect(log).toEqual(told);
    run(10);
    run(60, loud);
    expect(log).toEqual([...told, '90 end repeat:list']);
  });

  it('ends what was restored and does not hold again, and repeats nothing restored', () => {
    const { watch, log, run } = setup();
    watch.restore({ shown: [loop('list'), { cause: 'cpu' }], interrupted: [], ended: [{ cause: 'freezes' }] });
    run(60, { calls: { list: LOUD }, freezes: 1 });
    // The freezes hold again at minute 20: not shown again, but a second cause.
    expect(log).toEqual(['15 end cpu', '20 interrupt repeat:list freezes']);
  });

  it('does not interrupt again for what was interrupted for before a restart', () => {
    const { watch, log, run } = setup();
    watch.restore({ shown: [loop('list')], interrupted: [loop('list')], ended: [] });
    run(60, { calls: { list: LOUD }, cpu: 0.9 });
    expect(log).toEqual(['13 show cpu']);
  });

  it('does not count a minute without a processor reading as a busy one', () => {
    const { log, run } = setup();
    run(12, { cpu: 0.9 });
    run(3, { cpu: null });
    run(12, { cpu: 0.9 });
    expect(log).toEqual([]);
    run(1, { cpu: 0.9 });
    expect(log).toEqual(['28 show cpu']);
  });

  it('starts its windows again after a gap of more than 2 minutes', () => {
    const { log, run, sleep } = setup();
    run(14, { calls: { list: LOUD } });
    sleep(10);
    run(14, { calls: { list: LOUD } });
    expect(log).toEqual([]);
    run(1, { calls: { list: LOUD } });
    expect(log).toEqual(['39 show repeat:list']);
  });

  it('applies a changed setting at the next tick without raising a warning twice', () => {
    const { watch, log, run } = setup();
    const loud = { calls: { list: LOUD } };
    run(10, loud);
    watch.configure({ settings: { repeatMinutes: 5 } });
    run(1, loud);
    expect(log).toEqual(['11 show repeat:list']);
    watch.configure({ settings: { repeatMinutes: 20 } });
    run(40, loud);
    watch.configure({ settings: { interruptAfterMinutes: 1 } });
    run(10, loud);
    watch.configure({ settings: { expected: ['list'] } });
    run(10, loud);
    watch.configure({ settings: { expected: [] } });
    run(30, loud);
    expect(log).toEqual(['11 show repeat:list', '41 interrupt repeat:list', '66 end repeat:list']);
  });

  it('ends what is going on when turned off, and counts and raises nothing until turned on', () => {
    const { watch, log, run } = setup();
    const loud = { calls: { list: LOUD } };
    run(20, loud);
    watch.configure({ settings: { enabled: false } });
    run(60, { calls: { list: LOUD, save: LOUD }, cpu: 0.9 });
    expect(log).toEqual(['15 show repeat:list', '21 end repeat:list']);
    watch.configure({ settings: { enabled: true } });
    run(15, { calls: { save: LOUD } });
    expect(log).toEqual(['15 show repeat:list', '21 end repeat:list', '95 show repeat:save']);
  });

  it('keeps 500 names of a kind and never treats the rest together as one repeating call', () => {
    const { log, run } = setup();
    const known = Object.fromEntries(Array.from({ length: 500 }, (_, index) => [`n${index}`, 1]));
    const late = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`late${index}`, LOUD]));
    run(30, { calls: { ...known, ...late } });
    expect(log).toEqual([]);
    run(15, { calls: { ...known, ...late, n7: LOUD } });
    expect(log).toEqual(['45 show repeat:n7']);
  });

  it('carries on when a sink method throws or rejects', () => {
    let time = 0;
    const fail = (): never => { throw new Error('no window'); };
    const sink = { show: vi.fn(fail), interrupt: vi.fn(fail), end: vi.fn(async () => fail()) };
    const watch = createRunawayWatch({ now: () => time, sink });
    for (let minute = 1; minute <= 60; minute++) {
      watch.count({ kind: 'request', name: 'list', calls: minute <= 50 ? LOUD : 1 });
      time += MINUTE;
      expect(() => watch.tick({ cpuCores: 0 })).not.toThrow();
    }
    expect([sink.show.mock.calls.length, sink.interrupt.mock.calls.length, sink.end.mock.calls.length]).toEqual([1, 1, 1]);
  });

  it.each<[Partial<RunawaySettings>, string]>([
    [{ repeatPerSecond: Number.NaN }, 'repeatPerSecond is NaN. Allowed: a number above 0.'],
    [{ repeatMinutes: -1 }, 'repeatMinutes is -1. Allowed: a whole number from 1 to 1440.'],
    [{ repeatEvenness: 1.5 }, 'repeatEvenness is 1.5. Allowed: a number from 0 to 1.'],
    [{ cpuMinutes: 16 }, 'cpuMinutes is 16. Allowed: a whole number from 1 to cpuWindowMinutes.'],
  ])('refuses %o', (settings, message) => {
    expect(() => setup(settings)).toThrow(message);
  });

  it('keeps the settings in force when a change is refused', () => {
    const { watch, log, run } = setup();
    expect(() => watch.configure({ settings: { repeatPerSecond: 1, freezesPerHour: 0 } })).toThrow('freezesPerHour is 0');
    run(30, { calls: { list: 120 } });
    expect(log).toEqual([]);
  });
});

describe('createRunawayWatch, memory and JavaScript memory', () => {
  it.each([
    { residentHighUntil: 101, told: 'in_use 2500' },
    // 10 MB a minute, from the lowest reading of the first 15 minutes of the hour to that of the last.
    { residentHighUntil: 91, told: `heap_added ${10 * (60 - 15)}` },
  ])('interrupts with what holds now, $told, without ending or repeating the warning', ({ residentHighUntil, told }) => {
    let minute = 0;
    const log: string[] = [];
    const said = ({ memoryValue, value }: { memoryValue?: string | undefined; value: number }): string =>
      `${memoryValue} ${value / 1_000_000}`;
    const watch = createRunawayWatch({
      now: () => minute * MINUTE,
      sink: {
        show: ({ warning }) => log.push(`${minute} show ${said(warning)}`),
        interrupt: ({ warnings }) => log.push(`${minute} interrupt ${warnings.map(said).join(' ')}`),
        end: () => log.push(`${minute} end`),
      },
    }, { settings: { interruptAfterMinutes: 40 } });
    function runTo(last: number, { rssMb, heapMb }: { rssMb: number; heapMb: (at: number) => number }): void {
      while (minute < last) {
        minute++;
        watch.tick({ cpuCores: 0 }, { rssBytes: rssMb * 1_000_000, heapUsedBytes: heapMb(minute) * 1_000_000 });
      }
    }
    const growing = (at: number): number => 100 + 10 * at;

    // Only the heap grows, then resident memory crosses its limit too, and may fall before the
    // interrupt while the heap still grows.
    runTo(61, { rssMb: 500, heapMb: growing });
    runTo(residentHighUntil, { rssMb: 2_500, heapMb: growing });
    runTo(101, { rssMb: 500, heapMb: growing });
    runTo(160, { rssMb: 500, heapMb: () => growing(101) });

    expect(log).toEqual(['61 show heap_added 450', `101 interrupt ${told}`, '136 end']);
  });
});

