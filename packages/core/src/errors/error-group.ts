/**
 * @file What an error is grouped by, for every place that saves or sends one: its type and the first
 * place in the application's own code. Line numbers move between builds, so they are kept for reading
 * and left out of the group. One reading of the facts, so that a saved error and its exported copy get
 * one id.
 */
import type { ErrorLocation, ErrorOrigin } from '../contracts/observability-module/index.js';
import { describeErrorParts } from '../model-facing-tool-errors.js';
import { exportSafeName } from '../redaction-export-names.js';
import { redactErrorText, redactSecrets } from '../redaction.js';
import { crashFacts } from './code-locations.js';

export { crashFacts, type CrashFacts } from './code-locations.js';
export { programOutcome, type ProgramOutcome } from './program-outcome.js';
export { errorEvidence, type ErrorEvidence, type TraceErrorText } from './error-evidence.js';

const GROUP_ID_CHARS = 32;
const LIBRARY = /^(?:node:|node_modules\/|<)/;

export interface GroupFacts {
  readonly type: string | null;
  readonly code: string | null;
  readonly operation: string;
  readonly locations: readonly ErrorLocation[];
}

/** What the app told its store, which decides how an error reads. */
export interface ErrorGroupSettings {
  /** The app's own secrets, and any named with this one report. */
  readonly exactSecrets: readonly string[];
  readonly homeDir?: string | undefined;
  readonly appRoot?: string | undefined;
  /** Errors from these origins arrive with no usable code locations, so they group by operation. */
  readonly minifiedOrigins?: readonly ErrorOrigin[] | undefined;
}

export interface ReportedError {
  readonly error: unknown;
  readonly operation: string;
  /** A code the caller knows, in place of the one on the error. */
  readonly code?: string | undefined;
  readonly origin?: ErrorOrigin | undefined;
  /** The type the reporter names the error by. */
  readonly label?: string | undefined;
}

function nameOf(error: unknown): unknown {
  try {
    return (error as { name?: unknown } | null | undefined)?.name;
  } catch {
    return undefined;
  }
}

/**
 * The one type a reported error reads as, in the saved copy and in every copy sent out: the
 * reporter's label, else the error's own `name`, else its class. A label and a name can be assigned
 * any text, so each is taken only when it is a safe name. `Error` is what every error inherits, so
 * as a label or a name it says nothing and the next source is asked; the class also names a
 * registered subclass. A label that only repeats the built-in class says less than the own name of a
 * subclass, so it waits for that name. Never throws.
 */
export function reportedErrorType({ error }: { readonly error: unknown }, { label, exactSecrets }: {
  readonly label?: unknown;
  readonly exactSecrets?: ReadonlyArray<string | undefined | null> | undefined;
} = {}): string {
  const telling = (value: unknown): string | undefined => {
    const name = exportSafeName(value, { exactSecrets });
    return name === 'Error' ? undefined : name;
  };
  const byClass = describeErrorParts({ err: error }).label;
  return (label === byClass ? undefined : telling(label)) ?? telling(nameOf(error)) ?? exportSafeName(byClass) ?? 'Error';
}

/** `sha256Hex` is the caller's, so that this package needs no platform of its own. */
export function errorGroup({ type, code, operation, locations }: GroupFacts, { sha256Hex }: {
  readonly sha256Hex: (text: string) => string;
}) {
  const location = locations.find(({ file }) => !LIBRARY.test(file) && file !== '') ?? null;
  const basis = location === null
    ? ['operation', type ?? 'unknown', code, operation]
    : ['location', type ?? 'unknown', location.file, location.functionName];
  return {
    groupId: sha256Hex(JSON.stringify(basis)).slice(0, GROUP_ID_CHARS),
    groupedBy: location === null ? 'operation' as const : 'location' as const,
    type: type ?? 'unknown',
    code,
    location,
  };
}

type Text = (value: string | null | undefined, max?: number) => string | null;

function textOf({ exactSecrets, homeDir }: ErrorGroupSettings): Text {
  return (value, max = 128) => {
    if (value === null || value === undefined) return null;
    const masked = redactErrorText({ text: value }, { exactSecrets, homeDir });
    return masked.replace(/\p{Cc}+/gu, ' ').trim().slice(0, max) || null;
  };
}

/** A minified origin keeps no code locations, so its errors group by operation. */
function keptLocations({ found, origin, settings, text }: {
  found: readonly ErrorLocation[]; origin: ErrorOrigin | undefined; settings: ErrorGroupSettings; text: Text;
}): readonly ErrorLocation[] {
  if (origin !== undefined && (settings.minifiedOrigins?.includes(origin) ?? false)) return [];
  return found.map(location => ({
    file: text(location.file, 512) ?? '', line: location.line, functionName: text(location.functionName, 256),
  }));
}

/** The facts of one reported error, read from the raw value and masked. Never throws: `crashFacts`
 * reads a hostile value safely. */
export function errorGroupFacts({ error, operation, code, origin, label }: ReportedError, settings: ErrorGroupSettings): GroupFacts {
  const text = textOf(settings);
  const found = crashFacts(error, settings.appRoot,
    value => redactSecrets({ input: value }, { exactSecrets: settings.exactSecrets }));
  return {
    type: text(error === undefined ? null : reportedErrorType({ error }, { label, exactSecrets: settings.exactSecrets })),
    code: text(code ?? found.errorCode),
    operation: text(operation, 256) ?? 'unknown',
    locations: keptLocations({ found: found.locations, origin, settings, text }),
  };
}
