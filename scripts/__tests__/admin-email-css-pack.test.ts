import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('copies the email-editor CSS into dist when packing already-built JS', () => {
  const admin = new URL('../../packages/admin/', import.meta.url);
  const { name, version, files, scripts } = JSON.parse(readFileSync(new URL('package.json', admin), 'utf8'));
  const packRoot = mkdtempSync(join(tmpdir(), 'admin-email-css-pack-'));
  try {
    const source = 'src/screens/email/email.css';
    const built = 'dist/screens/email/email.css';
    mkdirSync(join(packRoot, 'src/screens/email'), { recursive: true });
    mkdirSync(join(packRoot, 'dist/screens/email'), { recursive: true });
    copyFileSync(new URL(source, admin), join(packRoot, source));
    writeFileSync(join(packRoot, 'dist/screens/email/EmailTemplateEditor.js'), "import './email.css';\n");
    writeFileSync(join(packRoot, 'package.json'), JSON.stringify({ name, version, files, scripts: { prepack: scripts.prepack } }));
    const [packed] = JSON.parse(execFileSync('npm', ['pack', '--json'], {
      cwd: packRoot, env: { ...process.env, npm_config_cache: join(packRoot, '.npm-cache') }, encoding: 'utf8',
    }));
    expect(packed.files.map(({ path }: { path: string }) => path)).toContain(built);
    expect(readFileSync(join(packRoot, built), 'utf8')).toBe(readFileSync(new URL(source, admin), 'utf8'));
  } finally {
    rmSync(packRoot, { recursive: true, force: true });
  }
}, 15_000);
