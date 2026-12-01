/** Direct buffered process execution; failures are returned to the caller. */
import { execFile, type ExecFileOptions } from "node:child_process";

export type BufferedCommandResult = {
  code: string | number | null | undefined;
  error: Error | null;
  ok: boolean;
  stderr: string;
  stdout: string;
};

/**
 * Run a command directly via `execFile`, buffering stdout/stderr and never
 * rejecting — failures are reported through the returned `ok`/`error` fields.
 *
 * @param command - The executable to run.
 * @param args - Arguments to pass to the executable.
 * @param opts - `child_process.execFile` options (a 120s timeout and 1MiB
 *   buffer apply unless overridden).
 * @returns The buffered result.
 */
export function execFileBuffered(
  command: string,
  args: readonly string[],
  opts: ExecFileOptions = {},
): Promise<BufferedCommandResult> {
  return new Promise((resolve) => {
    execFile(command, [...args], { timeout: 120_000, maxBuffer: 1024 * 1024, ...opts }, (error, stdout, stderr) => {
      resolve({
        code: error && "code" in error ? error.code : undefined,
        error,
        ok: !error,
        stderr: String(stderr).trim(),
        stdout: String(stdout).trim(),
      });
    });
  });
}
