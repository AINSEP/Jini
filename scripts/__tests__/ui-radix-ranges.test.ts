import { existsSync, readFileSync } from 'node:fs';
import { satisfies } from 'semver';
import { expect, it } from 'vitest';

const dependencies: Record<string, string> = JSON.parse(
  readFileSync(new URL('../../packages/ui/package.json', import.meta.url), 'utf8'),
).dependencies;

it.each([
  ['checkbox', '1.3.0', '1.3.11'],
  ['label', '2.1.0', '2.1.15'],
  ['radio-group', '1.3.0', '1.4.7'],
  ['select', '2.1.6', '2.3.7'],
  ['slot', '1.0.1', '1.3.3'],
])('allows older and current compatible Radix %s versions without pinning', (name, older, current) => {
  const range = dependencies[`@radix-ui/react-${name}`]!;
  expect(satisfies(older, range)).toBe(true);
  expect(satisfies(current, range)).toBe(true);
});

it('keeps existing server dependencies and admits email-editor CSS to the published package', () => {
  const manifest = (name: string) => JSON.parse(readFileSync(
    new URL(`../../packages/${name}/package.json`, import.meta.url), 'utf8',
  ));
  expect(satisfies('4.21.0', manifest('http-kit').peerDependencies.express)).toBe(true);
  expect(manifest('integrations').dependencies['@cfworker/json-schema']).toBeTruthy();
  const admin = manifest('admin');
  const css = admin.exports['./screens/email/email.css'];
  expect(css).toBe('./src/screens/email/email.css');
  expect(admin.files).toContain('src/**/*.css');
  expect(existsSync(new URL(`../../packages/admin/${css}`, import.meta.url))).toBe(true);
});
