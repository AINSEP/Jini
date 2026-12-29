import { realpath, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import type { LiveFixtureEngine, LiveFixtureOperation, LiveFixtureReply } from './index.js';

export type Frame = Record<string, unknown>;

export function asFrame(value: unknown): Frame {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Frame : {};
}

export function send(frame: Frame) {
  process.stdout.write(JSON.stringify(frame) + '\n');
}

export function cliProbe(engine: LiveFixtureEngine, args: readonly string[]) {
  if (args.includes('--version') || args.includes('-V')) {
    process.stdout.write(engine === 'claude' ? '2.1.358 (Claude Code)\n' : 'codex-cli 0.200.0\n');
    return true;
  }
  if (args.includes('--help') || args.includes('-h')) {
    const help = engine === 'claude'
      ? '--name --replay-user-messages --input-format --output-format --settings --setting-sources --add-dir --mcp-config --strict-mcp-config'
      : 'app-server exec --json --skip-git-repo-check --sandbox --ask-for-approval';
    process.stdout.write(help + '\n');
    return true;
  }
  if (args.includes('status') && (args.includes('auth') || args.includes('login'))) {
    process.stdout.write('{"loggedIn":true,"authMethod":"api_key"}\n');
    return true;
  }
  return false;
}

export function fixtureReplies(script: string | undefined) {
  const replies = JSON.parse(script ?? '[]') as LiveFixtureReply[];
  return () => replies.shift() ?? { text: 'Live agent fixture reply.' };
}

export async function readStdio(receive: (frame: Frame) => void | Promise<void>) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim()) await receive(asFrame(JSON.parse(line)));
  }
}

export function fixtureCommand(operation: LiveFixtureOperation) {
  if (operation.kind === 'command') return operation.command;
  if (/^[a-z0-9_./-]+$/iu.test(operation.path)) return `rm -- ${operation.path}`;
  return "rm -- '" + operation.path.replaceAll("'", "'\\''") + "'";
}

export async function applyOperation(operation: LiveFixtureOperation, approved: boolean, cwd: string) {
  if (!approved) return { error: true, text: 'Tool declined.' };
  // Fixture commands are reported on the real wire, but never interpreted by a shell.
  if (operation.kind === 'command') return { error: false, text: 'Fixture command completed.' };
  try {
    const root = await realpath(cwd);
    const requested = resolve(root, operation.path);
    const parent = await realpath(dirname(requested));
    const path = resolve(parent, basename(requested));
    const child = relative(root, path);
    if (!child || isAbsolute(child) || child === '..' || child.startsWith('..' + sep)) {
      return { error: true, text: 'Fixture delete must target a file in the workspace.' };
    }
    await unlink(path);
    return { error: false, text: 'Fixture file deleted.' };
  } catch (error) {
    // Filesystem errors can include paths that should stay off the fixture wire.
    if (!(error instanceof Error) || !('errno' in error)) throw error;
    return { error: true, text: 'Fixture could not delete the file.' };
  }
}
