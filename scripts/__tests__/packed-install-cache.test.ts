import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { checkPackedInstall } from '../check-packed-install.js';

it('fails the blocking install when a missing package exists only in the shared npm cache', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'packed-install-cache-'));
  const name = 'release-probe-dependency';
  const version = '1.0.0';
  let available = true;
  const server = createServer((request, response) => {
    if (!available) {
      response.writeHead(404).end();
    } else if (request.url === '/archive.tgz') {
      response.end(readFileSync(join(scratch, 'dependency.tgz')));
    } else {
      const { port } = server.address() as AddressInfo;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ name, 'dist-tags': { latest: version }, versions: {
        [version]: { name, version, dist: { tarball: `http://127.0.0.1:${port}/archive.tgz` } },
      } }));
    }
  });
  try {
    const tarRoot = join(scratch, 'payload');
    const payload = join(tarRoot, 'package');
    const cache = join(scratch, 'shared-cache');
    mkdirSync(payload, { recursive: true });
    writeFileSync(join(payload, 'package.json'), JSON.stringify({ name, version }));
    execFileSync('tar', ['-czf', join(scratch, 'dependency.tgz'), '-C', tarRoot, 'package']);

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    vi.stubEnv('npm_config_registry', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    vi.stubEnv('npm_config_cache', cache);
    const warm = join(scratch, 'warm');
    mkdirSync(warm);
    await promisify(execFile)('npm', ['install', `${name}@${version}`, '--no-audit', '--no-fund', '--ignore-scripts'], { cwd: warm });
    available = false;

    const root = join(scratch, 'workspace');
    const staged = join(scratch, 'staged');
    const pkg = { name: '@jini-ai/fixture', version, main: './index.js', dependencies: { [name]: version } };
    mkdirSync(join(root, 'packages/fixture'), { recursive: true });
    mkdirSync(staged);
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
    writeFileSync(join(root, 'packages/fixture/package.json'), JSON.stringify(pkg));
    writeFileSync(join(payload, 'package.json'), JSON.stringify(pkg));
    writeFileSync(join(payload, 'index.js'), 'module.exports = {};');
    execFileSync('tar', ['-czf', join(staged, 'jini-ai-fixture-1.0.0.tgz'), '-C', tarRoot, 'package']);

    await expect(checkPackedInstall({ root, names: [pkg.name] }, { staged })).resolves.toBe(false);
  } finally {
    vi.unstubAllEnvs();
    server.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}, 30_000);
