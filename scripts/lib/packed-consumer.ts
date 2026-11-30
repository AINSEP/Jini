import { execFileSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPackageSurface } from './api-surface.js';
import { buildAndPackClosure, readPackageJson } from './pack-jini-packages.js';
import { assertPackedProviderSurface } from './packed-provider-surface.js';

export interface ConsumerCommand {
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

function executeConsumerCommand({ command, args, cwd, env }: ConsumerCommand): string {
  return execFileSync(command, [...args], { cwd, env, encoding: 'utf8',
    timeout: 300_000, maxBuffer: 64 * 1024 * 1024 });
}

function assertInstalledCopies({ dir }: { dir: string }): void {
  if (lstatSync(dir).isSymbolicLink()) {
    throw new Error(`packed-consumer: installed Jini package contains a symlink: ${dir}`);
  }
  if (!lstatSync(dir).isDirectory()) return;
  for (const entry of readdirSync(dir)) assertInstalledCopies({ dir: join(dir, entry) });
}

function assertUiIconSurface({ hostDir }: { hostDir: string }): void {
  const pkgDir = join(hostDir, 'node_modules', '@jini-ai', 'ui');
  const manifest = readPackageJson({ dir: pkgDir });
  const surface = buildPackageSurface({ pkgDir, exportsField: manifest.exports });
  const symbols = surface['.']?.symbols ?? {};
  for (const name of ['Icon', 'IconName']) {
    if (!Object.hasOwn(symbols, name)) throw new Error(`packed-consumer: @jini-ai/ui is missing public ${name}`);
  }
  if (Object.hasOwn(symbols, 'ICON_RENDERERS')) {
    throw new Error('packed-consumer: @jini-ai/ui exposes internal ICON_RENDERERS');
  }
}

function consumerDependencies({ rootNames, tarballs }: {
  rootNames: readonly string[]; tarballs: ReadonlyMap<string, string>;
}): Record<string, string> {
  return Object.fromEntries(rootNames.map(name => {
    const tarball = tarballs.get(name);
    if (!tarball) throw new Error(`packed-consumer: no tarball was produced for ${name}`);
    return [name, `file:${tarball}`];
  }));
}

/** Build, install and exercise UI/runtime together outside the workspace, then remove all output.
 * Injected commands let unit tests verify failure/cleanup behavior without a registry or build;
 * the CLI always uses the real packer, npm installation and plain Node consumer.
 */
export function runPackedConsumerCanary({ repoRoot }: { repoRoot: string }, {
  buildAndPack = buildAndPackClosure, execute = executeConsumerCommand,
}: { buildAndPack?: typeof buildAndPackClosure; execute?: (required: ConsumerCommand) => string } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), 'jini-packed-consumer-'));
  const tarballs = mkdtempSync(join(tmpdir(), 'jini-consumer-tarballs-'));
  const rootNames = ['@jini-ai/ui', '@jini-ai/agent-runtime'];
  try {
    const packed = buildAndPack({ repoRoot, rootNames, destDir: tarballs });
    const dependencies = consumerDependencies({ rootNames, tarballs: packed.tarballPathByName });
    writeFileSync(join(scratch, 'package.json'), JSON.stringify({ private: true, type: 'module', dependencies }));
    copyFileSync(fileURLToPath(new URL('../testing/packed-consumer.mjs', import.meta.url)), join(scratch, 'consumer.mjs'));
    copyFileSync(fileURLToPath(new URL('../testing/provider-public-surface.json', import.meta.url)), join(scratch, 'provider-public-surface.json'));
    // Node preload/module search settings must not make an isolated consumer reach into the checkout.
    const env = { ...process.env, NODE_OPTIONS: '', NODE_PATH: '' };
    execute({ command: 'npm', args: ['install', '--no-audit', '--no-fund'], cwd: scratch, env });
    for (const name of packed.closure) assertInstalledCopies({ dir: join(scratch, 'node_modules', name) });
    assertUiIconSurface({ hostDir: scratch });
    assertPackedProviderSurface({ hostDir: scratch });
    const output = execute({ command: process.execPath, args: ['consumer.mjs'], cwd: scratch, env });
    if (!output.split(/\r?\n/).includes('PACKED_CONSUMER_FIXTURE_OK')) {
      throw new Error('packed-consumer: consumer did not report PACKED_CONSUMER_FIXTURE_OK');
    }
    return { ok: true, marker: 'PACKED_CONSUMER_OK', packages: packed.closure,
      packedTarballs: [...packed.tarballPathByName.values()] };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(tarballs, { recursive: true, force: true });
  }
}
