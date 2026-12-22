/** In-memory service ports for host and package tests. */
import type { ComputerUseAudit } from '../contracts.js';
import type { ComputerAuditPort } from '../audit.js';
import type { ComputerUseDriver } from '../driver.js';
import type { ComputerUsePorts } from '../ports.js';

export function createMemoryComputerAudit(): ComputerAuditPort & { rows: ComputerUseAudit[] } {
  const rows: ComputerUseAudit[] = [];
  return {
    rows,
    start(operation, app) {
      const id = String(rows.length + 1);
      rows.push({ id, at: Date.now(), operation, app, status: 'started', thumbnail: null });
      return id;
    },
    finish(id, status, thumbnail) {
      const row = rows.find((entry) => entry.id === id);
      if (row) Object.assign(row, { status, thumbnail });
    },
    recent: () => rows.slice(-24).reverse(),
  };
}

export type FakeComputerPorts = ComputerUsePorts & {
  audit: ReturnType<typeof createMemoryComputerAudit>;
  /** Mutable switches a test can flip. */
  control: { enabled: boolean; approveClipboard: boolean; saved: string | undefined };
  events: {
    changed: number; active: boolean[]; granted: string[]; authorized: { app: string; operation: string; caller: unknown }[];
    opened: string[]; approvals: unknown[]; bannersClosed: number; stopFromControls: (() => void) | undefined;
  };
};

export function createFakeComputerPorts({ driver, saved, controls = true }: {
  driver: ComputerUseDriver; saved?: string; controls?: boolean;
}): FakeComputerPorts {
  const control: FakeComputerPorts['control'] = { enabled: true, approveClipboard: true, saved };
  const events: FakeComputerPorts['events'] = {
    changed: 0, active: [], granted: [], authorized: [], opened: [], approvals: [], bannersClosed: 0, stopFromControls: undefined,
  };
  return {
    control, events,
    audit: createMemoryComputerAudit(),
    enabled: () => control.enabled,
    changed: () => { events.changed++; },
    activeChanged: (active) => { events.active.push(active); },
    granted: (name) => { events.granted.push(name); },
    authorize: (input, run) => { events.authorized.push(input); return run(); },
    controls: controls ? {
      hotkey: 'Ctrl+Escape',
      show: async ({ stop }) => { events.stopFromControls = stop; return () => { events.bannersClosed++; }; },
      approveClipboard: async (_signal, context) => { events.approvals.push(context); return control.approveClipboard; },
    } : undefined,
    settings: { load: () => control.saved, save: (provider) => { control.saved = provider; } },
    openProvider: async (entry) => { events.opened.push(entry.id); return driver; },
  };
}
