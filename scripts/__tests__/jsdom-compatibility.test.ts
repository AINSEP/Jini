import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { satisfies } from 'semver';
import { expect, it } from 'vitest';

const packages = new URL('../../packages/', import.meta.url);
const dependencyFields = ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies'] as const;

const jsdomRanges = globSync('*/package.json', { cwd: fileURLToPath(packages) }).flatMap(path => {
  const manifestPath = new URL(path, packages);
  const manifest: { name: string } & Partial<Record<typeof dependencyFields[number], Record<string, string>>> =
    JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!manifest.name.startsWith('@jini-ai/')) return [];
  return dependencyFields.flatMap(field => {
    const range = manifest[field]?.jsdom;
    return range === undefined ? [] : [{ packageName: manifest.name, field, range }];
  });
});

it.each(jsdomRanges)('$packageName $field supports jsdom 26 through 29', ({ range }) => {
  for (const version of ['26.0.0', '27.0.0', '28.0.0', '29.1.1']) {
    expect(satisfies(version, range), `jsdom ${version} must satisfy ${range}`).toBe(true);
  }
});
