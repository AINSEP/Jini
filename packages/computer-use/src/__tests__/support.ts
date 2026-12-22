import { createComputerUseService, type ComputerUseOptions } from '../service.js';
import type { ComputerProviderEntry } from '../ports.js';
import { createFakeComputerDriver, createFakeComputerPorts, fakeCapabilities, type FakeComputerDriver } from '../testing/index.js';

export const entry: ComputerProviderEntry = { id: 'cua', label: 'Cua Driver', implemented: true, capabilities: fakeCapabilities };
export const window = { app: 'editor', window: 'main' };

export function setup({ driver = createFakeComputerDriver(), options = {}, saved, controls }: {
  driver?: FakeComputerDriver; options?: Partial<ComputerUseOptions>; saved?: string; controls?: boolean;
} = {}) {
  const ports = createFakeComputerPorts({ driver, ...(saved === undefined ? {} : { saved }), ...(controls === undefined ? {} : { controls }) });
  const service = createComputerUseService(ports, { providers: [entry], ...options });
  const run = (operation: Parameters<typeof service.run>[0], input: object = window, signal = new AbortController().signal) =>
    service.run(operation, input, signal);
  return { driver, ports, service, run };
}

/** A service with an active control session on the fake editor. */
export async function started(input: Parameters<typeof setup>[0] = {}) {
  const context = setup(input);
  await context.service.listApps();
  await context.service.start(['editor']);
  context.driver.calls.length = 0;
  return context;
}

export const statuses = (ports: ReturnType<typeof setup>['ports']) => ports.audit.rows.map(({ operation, status }) => [operation, status]);
