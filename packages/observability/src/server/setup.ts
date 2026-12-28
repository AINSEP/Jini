import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_TRACE_RETENTION, type LocalTraceOpenOptions } from '@jini-ai/core/contracts/observability';
import { mountObservabilityRoutes, type ObservabilityRoutesDependencies, type ObservabilityRoutesOptions } from '../routes/index.js';
import { createObservabilityServer, type ObservabilityServerDependencies, type ObservabilityServerOptions } from './index.js';

type Settings = ReturnType<NonNullable<LocalTraceOpenOptions['recordingSettings']>>;
type Retention = Pick<Settings, 'maxAgeMs' | 'maxBytes'>;

const DEFAULTS = { ...DEFAULT_TRACE_RETENTION, captureUntil: 0 };
const CAPTURE_MS = 15 * 60 * 1_000;

function retained(value: unknown, fallback: number): number {
  // A malformed preference must never disable retention or enable recording.
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  return fallback;
}

function activeUntil(until: number, now = Date.now()): number {
  // Invalid or stale times fail closed, including a clock set back by more than the capture window.
  return until > now && until <= now + CAPTURE_MS ? until : 0;
}

function readSettings(path: string, defaults: Settings): Settings {
  try {
    const data = JSON.parse(readFileSync(path, 'utf8')) as Partial<Settings>;
    return {
      maxAgeMs: retained(data.maxAgeMs, defaults.maxAgeMs),
      maxBytes: retained(data.maxBytes, defaults.maxBytes),
      // A backwards clock or an edited preference must not grant a longer session.
      captureUntil: activeUntil(retained(data.captureUntil, 0)),
    };
  } catch {
    // First launch and unusable preferences both start without content capture.
    return defaults;
  }
}

function saveSettings(path: string, next: Settings): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const pending = path + '.pending';
  writeFileSync(pending, JSON.stringify(next), { mode: 0o600 });
  renameSync(pending, path);
}

function recordingSettings(path: string, defaults: Settings) {
  let current = readSettings(path, defaults);
  const apply = (next: Settings) => {
    // Expose the setting only after the preference has committed.
    saveSettings(path, next);
    current = next;
    return read();
  };
  const read = () => ({ ...current, captureUntil: activeUntil(current.captureUntil) });
  return {
    read,
    change: (limits: Partial<Retention>) => apply({
      ...current,
      maxAgeMs: retained(limits.maxAgeMs, current.maxAgeMs),
      maxBytes: retained(limits.maxBytes, current.maxBytes),
    }),
    captureTemporarily: () => apply({ ...current, captureUntil: Date.now() + CAPTURE_MS }),
    stopCapture: () => apply({ ...current, captureUntil: 0 }),
  };
}

/** Opens the store, loads its recording settings, and mounts authorized observability routes. */
export async function setupObservability(
  required: ObservabilityServerDependencies & Pick<ObservabilityRoutesDependencies, 'host' | 'authorize'>,
  optional: ObservabilityServerOptions & { routes?: ObservabilityRoutesOptions } = {},
) {
  const { appName, dataDir, host, authorize } = required;
  const path = join(dataDir, 'traces', encodeURIComponent(appName) + '.settings.json');
  const options = optional.store?.retention || {};
  const defaults = { ...DEFAULTS, maxAgeMs: retained(options.maxAgeMs, DEFAULTS.maxAgeMs), maxBytes: retained(options.maxBytes, DEFAULTS.maxBytes) };
  const settings = recordingSettings(path, defaults);
  const server = createObservabilityServer(required, {
    ...optional, store: { ...optional.store, retention: settings.read(), capture: 'metadata', recordingSettings: settings.read },
  });
  try {
    // Validate against the file before mounting the screen or letting the host admit events.
    if (optional.store?.recordKinds?.length) {
      if (!server.record) throw new Error('The trace store does not support declared record kinds.');
      await server.ready();
    }
    mountObservabilityRoutes({ host, authorize, reader: server.reader }, {
      ...optional.routes, clear: server.clear, exportStatus: server.exportStatus, losses: server.readLosses,
    });
  } catch (error) {
    // An incomplete mount must release the process monitors and the store.
    void server.close().catch(() => {});
    throw error;
  }
  return Object.assign(server, { settings });
}
