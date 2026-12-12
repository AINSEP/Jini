/**
 * Packs the app-modules package and the Jini kernel it imports for the Metro smoke.
 *
 * Uses the release-format `pnpm pack` output (so `workspace:` protocols are normalized), then
 * rewrites only the local install locator for `@jini-ai/core` to the sibling archive: the registry
 * version these archives name does not exist in the smoke's offline consumer. This mirrors
 * `scripts/check-packed-install.ts`; the archive is still installed by npm, never extracted by
 * hand into node_modules.
 *
 * Usage: node packages/rn-app-modules/scripts/pack-metro-tarballs.mjs <fresh-output-dir>
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const repoRoot = resolve(packageRoot, '../..');
const argument = process.argv[2];
if (!argument) {
  console.error('usage: node packages/rn-app-modules/scripts/pack-metro-tarballs.mjs <fresh-output-dir>');
  process.exit(1);
}
const output = resolve(argument);

// Never delete a caller-supplied path: only ever fill a fresh (or absent) directory.
if (existsSync(output)) {
  if (!statSync(output).isDirectory()) throw new Error(`${output} is not a directory`);
  if (readdirSync(output).length > 0) throw new Error(`${output} is not empty; pass a fresh output directory`);
} else {
  mkdirSync(output, { recursive: true });
}

function pack({ directory }) {
  execFileSync('pnpm', ['pack', '--pack-destination', output], { cwd: directory, stdio: 'inherit' });
}

function tarball({ prefix }) {
  const match = readdirSync(output).filter(name => name.startsWith(prefix) && name.endsWith('.tgz')).sort()[0];
  if (!match) throw new Error(`no ${prefix}*.tgz was produced in ${output}`);
  return join(output, match);
}

pack({ directory: packageRoot });
pack({ directory: join(repoRoot, 'packages/core') });

const nativeName = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')).name;
const coreManifest = JSON.parse(readFileSync(join(repoRoot, 'packages/core/package.json'), 'utf8'));
const coreName = coreManifest.name;
const nativeTarball = tarball({ prefix: nativeName.replace(/^@/u, '').replace(/\//gu, '-') });
const coreTarball = tarball({ prefix: coreName.replace(/^@/u, '').replace(/\//gu, '-') });

// Expected values are derived from the workspace source manifests, never restated by hand.
const sourceManifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
const NATIVE_EXPORT = './notifications';

/**
 * Checks the actual release-format archive BEFORE the local locator rewrite below.
 *
 * `pnpm pack` normalizes `workspace:` protocols, so this proves the published contract survived:
 * the optional host peers with their exact ranges and flags, the native-only export mapped to a
 * file that physically exists in the payload, and a semver core locator instead of a workspace one.
 */
function assertPackedManifest({ manifest, staging }) {
  for (const peer of ['react', 'react-native']) {
    const expected = sourceManifest.peerDependencies?.[peer];
    if (manifest.peerDependencies?.[peer] !== expected) {
      throw new Error(`packed peer ${peer} is ${JSON.stringify(manifest.peerDependencies?.[peer])}; expected ${JSON.stringify(expected)}`);
    }
    if (manifest.peerDependenciesMeta?.[peer]?.optional !== true) {
      throw new Error(`packed peer ${peer} is no longer marked optional`);
    }
  }
  const native = manifest.exports?.[NATIVE_EXPORT];
  if (!native || typeof native !== 'object') throw new Error(`packed exports["${NATIVE_EXPORT}"] is missing`);
  if (native.types !== './dist/notifications/index.d.ts' || native['react-native'] !== './dist/notifications/index.js') {
    throw new Error(`packed native export is ${JSON.stringify(native)}; expected only types and the react-native target`);
  }
  // Any Node-reachable alias (import/default/require/node) would let Node load the RN entry.
  for (const alias of ['import', 'require', 'default', 'node']) {
    if (alias in native) throw new Error(`packed native export exposes the Node-reachable "${alias}" alias`);
  }
  if (!existsSync(join(staging, 'package', native['react-native']))) {
    throw new Error(`packed native export target ${native['react-native']} is absent from the archive payload`);
  }
  const core = manifest.dependencies?.[coreName];
  if (core !== `^${coreManifest.version}`) {
    throw new Error(`packed ${coreName} locator is ${JSON.stringify(core)}; expected the normalized ^${coreManifest.version}`);
  }
}

// Keep the pnpm archive; replace only the un-installable registry locator with the local sibling.
const staging = mkdtempSync(join(tmpdir(), 'metro-pack-rewrite-'));
try {
  execFileSync('tar', ['-xzf', nativeTarball, '-C', staging]);
  const manifestFile = join(staging, 'package/package.json');
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  assertPackedManifest({ manifest, staging });
  manifest.dependencies = { ...manifest.dependencies, [coreName]: `file:${coreTarball}` };
  writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  execFileSync('tar', ['-czf', nativeTarball, '-C', staging, 'package']);
} finally {
  rmSync(staging, { recursive: true, force: true });
}

console.log(JSON.stringify({ output, nativeTarball, coreTarball }));
