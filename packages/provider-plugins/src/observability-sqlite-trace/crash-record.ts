/**
 * @file One saved crash, as it waits on disk for the next launch: built already redacted, and read
 * back only when every field has the expected shape.
 */
import { LOCAL_NATIVE_DESKTOP_CRASH_ROLE, type ErrorLocation, type FatalCrashReport } from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceTags } from './contract.js';
import { crashFacts, type TraceErrorText } from '@jini-ai/core/errors/group';
import { createTraceIdentifiers } from './identifiers.js';
import { mask, maskErrorText } from './redaction.js';

export interface CrashSettings {
  readonly tags: SqliteTraceTags;
  readonly errorText: TraceErrorText;
  readonly secrets: readonly string[];
  readonly homeDir?: string | undefined;
  /** The application's own folder; code locations inside it are kept relative to it. */
  readonly appRoot?: string | undefined;
  /** This process's launch, when the store records one. */
  readonly launch?: { readonly launchId: string; readonly appVersion: string | null } | undefined;
}

const VERSION = 1;
const MAX_MESSAGE_CHARS = 8_192;
const MAX_STACK_CHARS = 32_768;
const LAUNCH_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export interface CrashRecord {
  readonly version: typeof VERSION;
  readonly tags: SqliteTraceTags;
  readonly crashId: string;
  readonly at: number;
  readonly role: string;
  readonly launchId: string | null;
  readonly appVersion: string | null;
  readonly reason: string | null;
  readonly exitCode: number | null;
  readonly lastOperation: string | null;
  readonly traceId: string | null;
  readonly errorType: string | null;
  readonly errorCode: string | null;
  readonly locations: readonly ErrorLocation[];
  readonly stack: string | null;
  /** `null` unless the store keeps message text. */
  readonly message: string | null;
}

type Text = (value: string | null | undefined, max?: number) => string | null;

function masker(secrets: readonly string[], homeDir: string | undefined): Text {
  return (value, max = 128) => (value === null || value === undefined
    ? null : maskErrorText({ text: String(value), secrets, homeDir }).slice(0, max));
}

function thrownBy(report: FatalCrashReport): unknown {
  try { return report.error; } catch { return undefined; }
}

function messageOf(error: unknown): string | null {
  if (error === undefined) return null;
  try {
    if (error === null || (typeof error !== 'object' && typeof error !== 'function')) return String(error);
    const message: unknown = Reflect.get(error, 'message');
    return typeof message === 'string' ? message : null;
  } catch {
    return null;
  }
}

/** The same ids as the queued copy of this report gets, so the two are counted once. */
function crashIds({ report, settings }: { report: FatalCrashReport; settings: CrashSettings }) {
  const ids = createTraceIdentifiers(settings);
  const identify = (traceId: string | undefined) => ids.error({
    errorId: report.crash.crashId, traceId,
    operation: 'process.crash', message: '', occurredAt: 0, exactSecrets: report.exactSecrets,
  });
  let found: ReturnType<typeof identify>;
  // A bad trace id costs the link to the trace, not the crash. A bad crash id throws again.
  try { found = identify(report.crash.traceId ?? undefined); } catch { found = identify(undefined); }
  const { errorId, traceId } = found;
  return { crashId: errorId, traceId: traceId ?? null };
}

function launchFacts({ crash, settings, text }: { crash: FatalCrashReport['crash']; settings: CrashSettings; text: Text }) {
  // A native report discovered on disk belongs to an unknown earlier process.
  const launch = crash.role === LOCAL_NATIVE_DESKTOP_CRASH_ROLE ? undefined : settings.launch;
  const launchId = crash.launchId ?? launch?.launchId ?? null;
  return {
    // A launch id joins rows, so it is checked rather than masked.
    launchId: launchId !== null && LAUNCH_ID.test(launchId) ? launchId : null,
    appVersion: text(crash.appVersion ?? launch?.appVersion, 64),
  };
}

function signalFacts({ crash, text }: { crash: FatalCrashReport['crash']; text: Text }) {
  return {
    at: Number.isFinite(crash.at) ? Math.round(crash.at) : Date.now(),
    role: text(crash.role, 64) ?? 'unknown',
    reason: text(crash.reason),
    exitCode: Number.isSafeInteger(crash.exitCode) ? crash.exitCode : null,
    lastOperation: text(crash.lastOperation),
  };
}

function errorFacts({ error, settings, secrets, text }: {
  error: unknown; settings: CrashSettings; secrets: readonly string[]; text: Text;
}) {
  const facts = crashFacts(error, settings.appRoot, value => mask({ text: value, secrets }));
  return {
    errorType: text(facts.errorType),
    errorCode: text(facts.errorCode),
    locations: facts.locations.map(location => ({
      file: text(location.file, 512) ?? '', line: location.line, functionName: text(location.functionName, 256),
    })),
    stack: text(facts.stack, MAX_STACK_CHARS),
    message: settings.errorText === 'redacted' ? text(messageOf(error), MAX_MESSAGE_CHARS) : null,
  };
}

export function buildCrashRecord({ report, settings }: { report: FatalCrashReport; settings: CrashSettings }): CrashRecord {
  const secrets = [...settings.secrets, ...(report.exactSecrets ?? [])];
  const text = masker(secrets, settings.homeDir);
  return {
    version: VERSION,
    tags: settings.tags,
    ...crashIds({ report, settings }),
    ...signalFacts({ crash: report.crash, text }),
    ...launchFacts({ crash: report.crash, settings, text }),
    ...errorFacts({ error: thrownBy(report), settings, secrets, text }),
  };
}

type Check = (value: unknown) => boolean;

const isText: Check = value => typeof value === 'string';
const isOptionalText: Check = value => value === null || typeof value === 'string';
const isOptionalInteger: Check = value => value === null || Number.isSafeInteger(value);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const hasShape = (value: unknown, shape: Readonly<Record<string, Check>>): boolean => (
  isObject(value) && Object.entries(shape).every(([key, check]) => check(value[key])));

const TAGS = { app: isText, scenario: isText, commit: isText };
const LOCATION = { file: isText, line: isOptionalInteger, functionName: isOptionalText };
const RECORD: Readonly<Record<Exclude<keyof CrashRecord, 'version'>, Check>> = {
  tags: value => hasShape(value, TAGS),
  crashId: isText, at: Number.isSafeInteger, role: isText, launchId: isOptionalText, appVersion: isOptionalText,
  reason: isOptionalText, exitCode: isOptionalInteger, lastOperation: isOptionalText, traceId: isOptionalText,
  errorType: isOptionalText, errorCode: isOptionalText,
  locations: value => Array.isArray(value) && value.every(entry => hasShape(entry, LOCATION)),
  stack: isOptionalText, message: isOptionalText,
};

export type ParsedCrash =
  | { readonly kind: 'record'; readonly record: CrashRecord }
  /** Written by a newer version of this package: left for it to read. */
  | { readonly kind: 'newer' }
  | { readonly kind: 'damaged' };

export function parseCrashRecord(text: string): ParsedCrash {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { kind: 'damaged' }; }
  if (!isObject(value)) return { kind: 'damaged' };
  // Only a later whole-number version is a newer package's file. Any other version this package does
  // not write (1.5, 0, text) names no format, so the file is damaged and removed.
  if (Number.isSafeInteger(value.version) && (value.version as number) > VERSION) return { kind: 'newer' };
  if (value.version !== VERSION || !hasShape(value, RECORD)) return { kind: 'damaged' };
  return { kind: 'record', record: value as unknown as CrashRecord };
}
