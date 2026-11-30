/** Compare source on disk with observed coverage without changing any package's coverage gate. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const axes = ['lines', 'branches', 'functions'];
const states = ['observed', 'unmeasured', 'empty-map', 'held'];
const omittedDirectories = new Set([
  '__tests__', '__mocks__', '__fixtures__', 'fixtures', 'test', 'tests',
  'node_modules', 'dist', 'coverage', '.git',
]);

/** Match pnpm's package roots; embedded plugin manifests are not independent workspaces. */
export function workspacePackages({ root }) {
  const paths = readdirSync(join(root, 'packages'), { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => `packages/${entry.name}`);
  paths.push('packages/cms/forms');
  return paths.filter(path => existsSync(join(root, path, 'package.json'))).sort()
    .map(path => ({ path, manifest: JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8')) }));
}

function isSourceCode({ name }) {
  return /\.(?:[cm]?[jt]s|[jt]sx)$/.test(name) && !/\.(?:test|spec)\./.test(name);
}

function sourceFiles({ root, directory }) {
  if (!existsSync(join(root, directory))) return [];
  const files = [];
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory() && !omittedDirectories.has(entry.name)) {
      files.push(...sourceFiles({ root, directory: path }));
    } else if (entry.isFile() && isSourceCode({ name: entry.name })) {
      files.push(path);
    }
  }
  return files.sort();
}

function observedAxis({ value }) {
  // Zero locations is not 100% verified behavior, nor proof that a source file is type-only.
  if (value.total === 0) return null;
  return { total: value.total, covered: value.covered, pct: 100 * value.covered / value.total };
}

function sourceFile({ path, hold, merged, measured }) {
  const coverage = measured.has(path) && !hold ? merged.fileCoverageFor(path).toSummary().toJSON() : null;
  const values = Object.fromEntries(axes.map(axis => [axis, coverage ? observedAxis({ value: coverage[axis] }) : null]));
  let status = 'unmeasured';
  if (coverage) status = axes.some(axis => values[axis] !== null) ? 'observed' : 'empty-map';
  if (hold) status = 'held';
  return { path, status, axes: values };
}

/** This is deliberately independent of coverage.include/exclude and whether a package has a test script. */
export function createSourceCensus({ root, merged, revision }) {
  const measured = new Set(merged.files());
  const packages = workspacePackages({ root }).map(({ path, manifest }) => {
    const hold = path === 'packages/commerce' ? 'Temporary owner commerce hold' : null;
    const files = sourceFiles({ root, directory: `${path}/src` })
      .map(path => sourceFile({ path, hold, merged, measured }));
    return { path, name: manifest.name ?? path, testCommand: manifest.scripts?.test ?? null, hold, files };
  });
  const inventoried = new Set(packages.flatMap(pkg => pkg.files.map(file => file.path)));
  return { version: 1, revision, scope: 'package-owned src code', packages,
    outsideCensus: [...measured].filter(path => !inventoried.has(path)).sort() };
}

export function sourceCensusWarnings({ census }) {
  const files = census.packages.flatMap(pkg => pkg.files);
  const unmeasured = files.filter(file => file.status === 'unmeasured').length;
  const empty = files.filter(file => file.status === 'empty-map').length;
  return [
    ...(unmeasured ? [`${unmeasured} source files have no coverage map; see coverage-source-census.md.`] : []),
    ...(empty ? [`${empty} source files have no executable locations in their maps; review before approving exceptions.`] : []),
  ];
}

function cell({ value }) {
  return String(value).replaceAll('|', '&#124;').replaceAll('\r', ' ').replaceAll('\n', ' ');
}

function packageRow({ pkg }) {
  const counts = states.map(state => pkg.files.filter(file => file.status === state).length);
  return [pkg.path, pkg.files.length, ...counts, pkg.testCommand ?? 'NO TEST SCRIPT', pkg.hold ?? '-']
    .map(value => cell({ value })).join(' | ');
}

function axisCell({ file, axis }) {
  const value = file.axes[axis];
  if (value) return `${value.covered}/${value.total} (${value.pct.toFixed(1)}%)`;
  return file.status === 'observed' || file.status === 'empty-map' ? 'no locations' : file.status;
}

function fileRow({ file }) {
  return [file.path, file.status, ...axes.map(axis => axisCell({ file, axis }))]
    .map(value => cell({ value })).join(' | ');
}

export function renderSourceCensus({ census }) {
  return ['# Jini source coverage census', '', `Revision: ${cell({ value: census.revision })}`, '',
    `Scope: ${census.scope} (.ts/.tsx/.mts/.cts/.js/.jsx/.mjs/.cjs, including declarations).`,
    'Independent of package coverage filters; nested CMS forms has its own package row.',
    'Test/spec files, test fixtures/mocks, generated dist, coverage and node_modules are omitted.',
    'This is a src census, not a packed-artifact manifest: shipped code outside src needs a separate census.',
    'Unmeasured axes are unknown, not zero. An empty-map is not an approved exception.',
    'Barrels, type-only files, OS paths and sort tie-breakers need explicit file-and-axis review.',
    'Temporary owner commerce hold: commerce source stays visible; held axes never count as measured.', '',
    'package | source files | observed | unmeasured | empty-map | held | test command | hold',
    '---|---|---|---|---|---|---|---', ...census.packages.map(pkg => packageRow({ pkg })), '',
    'path | status | lines | branches | functions', '---|---|---|---|---',
    ...census.packages.flatMap(pkg => pkg.files.map(file => fileRow({ file }))), '',
    'Coverage maps outside this census (retained in the existing measured report; review scope or source drift):', '',
    ...census.outsideCensus.map(path => `- ${cell({ value: path })}`), '',
  ].join('\n');
}
