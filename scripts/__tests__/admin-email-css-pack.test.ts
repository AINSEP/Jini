import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';

it('copies the email-editor and media CSS into dist when packing already-built JS', () => {
  const admin = new URL('../../packages/admin/', import.meta.url);
  const { name, version, files, scripts } = JSON.parse(readFileSync(new URL('package.json', admin), 'utf8'));
  const packRoot = mkdtempSync(join(tmpdir(), 'admin-email-css-pack-'));
  try {
    const sheets = ['screens/email/email.css', 'screens/media/media.css'];
    for (const sheet of sheets) {
      mkdirSync(join(packRoot, 'src', dirname(sheet)), { recursive: true });
      mkdirSync(join(packRoot, 'dist', dirname(sheet)), { recursive: true });
      copyFileSync(new URL(`src/${sheet}`, admin), join(packRoot, 'src', sheet));
    }
    writeFileSync(join(packRoot, 'dist/screens/email/EmailTemplateEditor.js'), "import './email.css';\n");
    writeFileSync(join(packRoot, 'package.json'), JSON.stringify({ name, version, files, scripts: { prepack: scripts.prepack } }));
    const [packed] = JSON.parse(execFileSync('npm', ['pack', '--json'], {
      cwd: packRoot, env: { ...process.env, npm_config_cache: join(packRoot, '.npm-cache') }, encoding: 'utf8',
    }));
    for (const sheet of sheets) {
      expect(packed.files.map(({ path }: { path: string }) => path)).toContain(`dist/${sheet}`);
      expect(readFileSync(join(packRoot, 'dist', sheet), 'utf8')).toBe(readFileSync(new URL(`src/${sheet}`, admin), 'utf8'));
    }
  } finally {
    rmSync(packRoot, { recursive: true, force: true });
  }
}, 15_000);
