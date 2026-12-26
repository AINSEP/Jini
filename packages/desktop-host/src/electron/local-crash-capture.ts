import { lstatSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { LOCAL_NATIVE_DESKTOP_CRASH_ROLE, type FatalCrashReporter } from '@jini-ai/core/contracts/observability-module';

const dumpName = /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.dmp$/i;

interface CrashCaptureOptions {
  /** Bind to the framework crash reporter before the app's ready event. */
  start(options: { uploadToServer: false }): void;
  /** The app's configured crash-dump directory. */
  directory: string;
  /** Bind to the local store before it imports its waiting crash records. */
  fatal: FatalCrashReporter;
  onFailure(error: unknown): void;
}

function dumpFolders(directory: string) {
  // The database layout differs across platforms. Read only the known report directories.
  return ['completed', 'pending', 'reports'].map(name => join(directory, name));
}

function filesFor(directory: string) {
  try {
    return lstatSync(directory).isDirectory() ? readdirSync(directory) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function importDump(directory: string, name: string, capture: CrashCaptureOptions): void {
  const id = dumpName.exec(name)?.[1];
  if (!id) return;
  const file = join(directory, name);
  const stats = lstatSync(file);
  if (!stats.isFile() || stats.size === 0) return;
  // Store only evidence that a native crash occurred. A dump can include private process memory.
  const result = capture.fatal.reportFatal({
    crash: {
      kind: 'process_crash', crashId: `native-${id.toLowerCase()}`, at: Math.trunc(stats.mtimeMs),
      role: LOCAL_NATIVE_DESKTOP_CRASH_ROLE, launchId: null, appVersion: null, reason: 'native-crash', exitCode: null,
    },
  });
  if (result.saved) unlinkSync(file);
  else capture.onFailure(new Error('The local native crash record could not be saved.'));
}

function importDumps(directory: string, capture: CrashCaptureOptions): void {
  for (const name of filesFor(directory)) {
    try { importDump(directory, name, capture); }
    catch (error) { capture.onFailure(error); }
  }
}

/** Run once in the primary desktop instance, before opening the local trace store. */
export function startElectronLocalCrashCapture(capture: CrashCaptureOptions): void {
  // The previous instance left its dumps on disk. This one must start with uploads disabled.
  for (const directory of dumpFolders(capture.directory)) {
    try { importDumps(directory, capture); }
    catch (error) { capture.onFailure(error); }
  }
  capture.start({ uploadToServer: false });
}
