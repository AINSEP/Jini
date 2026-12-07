import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cpSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('./fixtures/canvas-browser/', import.meta.url));
const exec = promisify(execFile);
const workspacePackages = fileURLToPath(new URL('../../packages/', import.meta.url));

export async function packCanvasHost({ destination }: { destination: string }): Promise<readonly string[]> {
  await Promise.all(['core', 'protocol', 'ui', 'canvas'].map(name => {
    // Packing with pnpm converts workspace ranges into the public versions npm installs.
    return exec('corepack', ['pnpm', 'pack', '--pack-destination', destination], {
      cwd: join(workspacePackages, name), encoding: 'utf8',
    });
  }));
  return readdirSync(destination).filter(name => name.endsWith('.tgz')).map(name => join(destination, name));
}

export async function installCanvasHost({ directory, tarballs, react }: {
  directory: string; tarballs: readonly string[]; react: string;
}, { browser = false }: { browser?: boolean } = {}): Promise<void> {
  const tools = browser ? ['vite@6.4.5', 'playwright@1.58.2'] : [];
  cpSync(source, directory, { recursive: true });
  await exec('npm', [
    'install', '--no-audit', '--no-fund', '--prefer-offline', '--cache', join(dirname(tarballs[0]!), 'npm-cache'),
    ...tarballs, `react@${react}`, `react-dom@${react}`, ...tools,
  ], { cwd: directory, encoding: 'utf8', timeout: 100_000 });
}

export function runCanvasHost({ directory, entry, args = [] }: {
  directory: string; entry: string; args?: readonly string[];
}): Promise<{ stdout: string; stderr: string }> {
  return exec(process.execPath, [entry, ...args], { cwd: directory, encoding: 'utf8', timeout: 45_000 });
}
