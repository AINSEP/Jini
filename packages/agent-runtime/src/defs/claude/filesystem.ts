import { recordLaunchTempOwner } from '@jini-ai/platform/process';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { win32 } from 'node:path';
import type { RuntimeBuildOptions } from '@jini-ai/core/contracts/agents';

/** The launcher's mutable run input, as far as this policy touches it. */
export type ClaudeFilesystemRunInput = RuntimeBuildOptions & { filesystemRuntimeReadPaths?: readonly string[]; filesystemRuntimeTempBase?: string };

/** The runtime port's filesystem policy members the supported branch reads. */
export interface ClaudeFilesystemPolicy {
  runtimePaths(required: { launchPath: string }): readonly string[];
  settings(required: { options: RuntimeBuildOptions; writeProtectedPaths?: readonly string[]; stagedConfigDir?: string; sourceConfigDir?: string }): string;
}

async function prepareClaudeRuntimeTemp({ input, spawnEnv, runtimeTemps }: { input: ClaudeFilesystemRunInput; spawnEnv: NodeJS.ProcessEnv; runtimeTemps: string[] }): Promise<void> {
  // Read denies also block create/unlink, so Claude's cwd files cannot live under /tmp.
  // /var/tmp exists on macOS/Linux; its realpath plus /claude-<uid> must fit 44 bytes
  // or the policy refuses launch instead of letting Bash fall back to shared scratch.
  // mkdtemp creates a private 0700 directory; register cleanup before resolving aliases.
  const runtimeTemp = await fs.mkdtemp('/var/tmp/jini-');
  runtimeTemps.push(runtimeTemp);
  input.filesystemRuntimeTempBase = await fs.realpath(runtimeTemp);
  await recordLaunchTempOwner({ directory: runtimeTemp });
  spawnEnv.CLAUDE_CODE_TMPDIR = input.filesystemRuntimeTempBase;
}

/** Windows ignores the 0700 mode, so privacy comes from the parent: the user's own profile temp,
 * whose inherited ACL admits that account. `TEMP` is not used because it can name a shared folder.
 * A junction that moves the directory elsewhere is refused. */
async function prepareWindowsRuntimeTemp({ input, spawnEnv, runtimeTemps }: { input: ClaudeFilesystemRunInput; spawnEnv: NodeJS.ProcessEnv; runtimeTemps: string[] }): Promise<void> {
  const parent = win32.join(await fs.realpath(homedir()), 'AppData', 'Local', 'Temp');
  const runtimeTemp = await fs.mkdtemp(win32.join(parent, 'jini-'));
  runtimeTemps.push(runtimeTemp);
  const canonical = await fs.realpath(runtimeTemp);
  // Windows paths compare without case.
  if (win32.dirname(canonical).toLowerCase() !== parent.toLowerCase()) {
    throw new Error('Runtime temp directory must stay inside the user profile');
  }
  await recordLaunchTempOwner({ directory: runtimeTemp });
  input.filesystemRuntimeTempBase = canonical;
  spawnEnv.CLAUDE_CODE_TMPDIR = canonical;
}

export const claudeFilesystemAdapter = {
  prepare({ input, spawnEnv, runtimeTemps }: { input: ClaudeFilesystemRunInput; spawnEnv: NodeJS.ProcessEnv; runtimeTemps: string[] }): Promise<void> | void {
    if (process.platform === 'win32') return prepareWindowsRuntimeTemp({ input, spawnEnv, runtimeTemps });
    return prepareClaudeRuntimeTemp({ input, spawnEnv, runtimeTemps });
  },
  unsupported({ input }: { input: ClaudeFilesystemRunInput }): void {
    // Personal Claude hooks/permissions stay excluded even on an unconfined CLI fallback.
    input.settingSources = [];
  },
  supported({ input, launchPath, spawnEnv }: { input: ClaudeFilesystemRunInput; launchPath: string; spawnEnv: NodeJS.ProcessEnv }, { filesystem }: { filesystem: ClaudeFilesystemPolicy }): void {
    input.filesystemRuntimeReadPaths = filesystem.runtimePaths({ launchPath });
    // Validates host settings here so a malformed value fails cleanly; buildArgs merges again (idempotent).
    input.settings = filesystem.settings({ options: input });
    // A login environment can otherwise force auto-memory back on despite the host setting.
    spawnEnv.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  },
};
