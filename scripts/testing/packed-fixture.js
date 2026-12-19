/** Offline packed imports use plain Node in a disposable directory, never workspace symlinks. */
import { execFile, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parseNpmPackJson } from '../lib/npm-pack-json.js';
const exec = promisify(execFile);
export const packages = fileURLToPath(new URL('../../packages/', import.meta.url));
export function fixture(prefix) {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
    return dir;
}
/** Replaces any copied checkout with tarball files only: an overlay would mask a runtime file missing from `files`. */
export async function pack(dir, name) {
    const source = join(packages, name), dest = join(dir, 'node_modules', '@jini-ai', name);
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dest, { recursive: true });
    // Let the test runner service worker messages during archive creation and extraction.
    const { stdout } = await exec('npm', ['pack', '--offline', '--ignore-scripts', '--json', '--cache', join(dir, 'npm-cache'), '--pack-destination', dir], { cwd: source, encoding: 'utf8' });
    const result = parseNpmPackJson({ stdout });
    await exec('tar', ['-xzf', join(dir, result.filename), '-C', dest, '--strip-components', '1']);
}
export function copyPackage(dir, name, source) {
    const dest = join(dir, 'node_modules', name), root = realpathSync(source);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(root, dest, { recursive: true, filter: path => !relative(root, path).split(sep).includes('node_modules') });
}
function runtimeDependencyRoot(dependency, req) {
    // paths() is null for a builtin name, yet npm ships packages that share one (readable-stream loads the npm
    // string_decoder as 'string_decoder/'). Declared dependencies must resolve to packages, never silent builtin skips.
    const candidate = (req.resolve.paths(`${dependency}/`) ?? []).map(path => join(path, dependency)).find(path => existsSync(join(path, 'package.json')));
    if (!candidate)
        throw new Error(`Cannot locate declared dependency ${dependency}`);
    let parent = realpathSync(candidate);
    while (!existsSync(join(parent, 'package.json')) || JSON.parse(readFileSync(join(parent, 'package.json'), 'utf8')).name !== dependency) {
        const next = dirname(parent);
        if (next === parent)
            throw new Error(`Cannot locate ${dependency}`);
        parent = next;
    }
    return parent;
}
export function copyRuntimeTree(dir, name, source, seen = new Set()) {
    if (seen.has(name))
        return;
    seen.add(name);
    copyPackage(dir, name, source);
    const root = realpathSync(source), manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')), req = createRequire(join(root, 'package.json'));
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
        if (dependency.startsWith('@jini-ai/')) {
            copyRuntimeTree(dir, dependency, join(packages, dependency.slice('@jini-ai/'.length)), seen);
            continue;
        }
        const parent = runtimeDependencyRoot(dependency, req);
        copyRuntimeTree(dir, dependency, parent, seen);
    }
}
export function run(dir, source) { return spawnSync(process.execPath, ['--input-type=module', '-e', source], { cwd: dir, encoding: 'utf8' }); }
//# sourceMappingURL=packed-fixture.js.map