/**
 * @file Saves one crash while the process is ending. It never touches the store's queued connection,
 * which may be inside a transaction: the record goes to a file that the next open imports.
 */
import type { FatalCrashReporter } from '@jini-ai/core/contracts/observability-module';
import { crashDirectory, crashFileName, writeCrashFile } from './crash-files.js';
import { buildCrashRecord, type CrashSettings } from './crash-record.js';

const ERROR_CODE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** A system or store code only: an error's text can hold a path. */
function codeOf(error: unknown): string | null {
  try {
    const code: unknown = (error as { code?: unknown } | null | undefined)?.code;
    return typeof code === 'string' && ERROR_CODE.test(code) ? code : null;
  } catch {
    return null;
  }
}

/** Absent for a trace held only in memory, which has no place to leave a file. */
export function createFatalCrashReporter({ path, ...settings }: CrashSettings & { path: string }): FatalCrashReporter | undefined {
  const directory = crashDirectory(path);
  if (directory === undefined) return undefined;
  return {
    reportFatal(report) {
      try {
        const record = buildCrashRecord({ report, settings });
        writeCrashFile({ directory, name: crashFileName(record), text: JSON.stringify(record) });
        return { saved: true };
      } catch (error) {
        return { saved: false, errorCode: codeOf(error) };
      }
    },
  };
}

/** Spreads the crash reporter onto a handle only where there is one. */
export function fatalOf({ fatal }: { readonly fatal?: FatalCrashReporter }): { fatal?: FatalCrashReporter } {
  return fatal === undefined ? {} : { fatal };
}
