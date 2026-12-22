/** Runner-independent driver checks. Supply the runner's `it`, as in the core provider-entry testkit. */
import { validateComputerImage } from '../audit.js';
import type { ComputerTarget } from '../contracts.js';
import type { ComputerUseDriver } from '../driver.js';

export interface ComputerUseDriverConformance {
  /** A fresh, working driver per check, bound to a disposable desktop. */
  readonly makeDriver: () => ComputerUseDriver | Promise<ComputerUseDriver>;
  /** An app and window that the driver's desktop really has. */
  readonly target: ComputerTarget;
}

type Registrar = (title: string, test: () => Promise<void>) => unknown;

const live = () => new AbortController().signal;
const expect = (holds: boolean, message: string) => { if (!holds) throw new Error(message); };
const rejects = async (work: () => Promise<unknown>) => work().then(() => false, () => true);

type Check = [title: string, run: (driver: ComputerUseDriver, target: ComputerTarget) => Promise<void>];

const checks: Check[] = [
  ['lists apps with unique ids and a non-empty identity', async (driver) => {
    const apps = await driver.listApps(live());
    expect(apps.length > 0, 'Expected at least one app');
    expect(new Set(apps.map(({ id }) => id)).size === apps.length, 'App ids must be unique');
    expect(apps.every(({ name, identity }) => typeof name === 'string' && identity.length > 0), 'Every app needs a name and identity');
  }],
  ['lists the target window', async (driver, target) => {
    const windows = await driver.listWindows(target.app, live());
    expect(windows.some(({ id }) => id === target.window), 'The target window is missing');
  }],
  ['reports completeness and well-formed elements', async (driver, target) => {
    const snapshot = await driver.snapshot(target, live());
    expect(typeof snapshot.complete === 'boolean', 'complete must be a boolean');
    expect(snapshot.elements.every(({ id, depth, role, label }) =>
      typeof id === 'string' && Number.isSafeInteger(depth) && typeof role === 'string' && typeof label === 'string'), 'Malformed element');
  }],
  ['captures a recordable thumbnail', async (driver, target) => {
    validateComputerImage(await driver.screenshot(target, 200, live()), 120_000);
  }],
  ['refuses a window it was not asked about', async (driver, target) => {
    expect(await rejects(() => driver.snapshot({ app: target.app, window: 'no-such-window' }, live())), 'Read an unknown window');
    expect(await rejects(() => driver.listWindows('no-such-app', live())), 'Listed an unknown app');
  }],
  ['sends nothing once the signal is aborted', async (driver, target) => {
    const controller = new AbortController();
    controller.abort();
    expect(await rejects(() => driver.act(target, { kind: 'click', target: { kind: 'element', id: 'any' } }, controller.signal)),
      'Acted after abort');
  }],
  ['can be closed twice', async (driver) => { driver.close(); driver.close(); }],
];

export function runComputerUseDriverConformance(describeFn: Registrar, { makeDriver, target }: ComputerUseDriverConformance): void {
  for (const [title, run] of checks) {
    describeFn(title, async () => {
      const driver = await makeDriver();
      try { await run(driver, target); }
      finally { driver.close(); }
    });
  }
}
