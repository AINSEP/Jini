/** Compare suppressions in tracked source against the base revision, independent of their line numbers. */
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import tseslint from 'typescript-eslint';

const sourceFile = /^(?:(?:packages|examples|scripts)\/.*|(?:vitest|jest)(?:\.[^/]+)*\.config)\.[cm]?[jt]sx?$/;
const testFile = /(?:^|\/)(?:__tests__|test|tests)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;
const configFile = /(?:^|\/)(?:vitest|jest)(?:\.[^/]+)?\.config\.[cm]?[jt]sx?$/;
const runnerModules = new Set(['vitest', 'node:test', '@jest/globals', '@playwright/test']);
const testNames = ['describe', 'it', 'test', 'suite', 'specify'];
const suppression = /\b(?:c8|v8|istanbul)\s+ignore\s+(?:next|start|stop|file|if|else)\b/i;

function importedTestNames(ast) {
  const names = new Set(testNames);
  for (const node of ast.body) {
    if (node.type !== 'ImportDeclaration' || !runnerModules.has(node.source.value)) continue;
    for (const item of node.specifiers) {
      if (testNames.includes(item.imported?.name) || item.type === 'ImportDefaultSpecifier') names.add(item.local.name);
    }
  }
  return names;
}

const propertyName = property => property.computed ? property.key.value : property.key.name ?? property.key.value;

function memberMethod({ node, names }) {
  if (node.type !== 'MemberExpression') return undefined;
  let root = node.object;
  while (root.type === 'MemberExpression') root = root.object;
  if (root.type !== 'Identifier' || !names.has(root.name)) return undefined;
  return node.computed ? node.property.value : node.property.name;
}

function testSuppression({ node, names }) {
  const method = memberMethod({ node, names });
  if (['only', 'skip', 'todo'].includes(method)) return method;
  if (node.type !== 'CallExpression') return undefined;
  if (['fit', 'fdescribe', 'xit', 'xdescribe', 'xtest'].includes(node.callee.name)) return node.callee.name;
  const conditional = memberMethod({ node: node.callee, names });
  const condition = node.arguments[0];
  if (condition?.type !== 'Literal') return undefined;
  if (conditional === 'skipIf' && condition.value === true) return 'skipIf(true)';
  if (conditional === 'runIf' && condition.value === false) return 'runIf(false)';
  return undefined;
}

function inspectCoverage({ node, add, source }) {
  if (node.type !== 'Property' || propertyName(node) !== 'coverage' || node.value.type !== 'ObjectExpression') return;
  for (const option of node.value.properties) {
    if (option.type !== 'Property' || propertyName(option) !== 'exclude') continue;
    const entries = option.value.type === 'ArrayExpression' ? option.value.elements.filter(Boolean) : [option.value];
    for (const entry of entries) add('coverage-exclude', entry.type === 'Literal' ? JSON.stringify(entry.value) : source.slice(...entry.range), entry);
  }
}

function scanFile({ file, source }) {
  const { ast, visitorKeys } = tseslint.parser.parseForESLint(source, { filePath: file, loc: true, range: true, comment: true });
  const findings = [];
  const add = (rule, detail, node) => findings.push({ file, rule, detail, line: node.loc.start.line });
  const isTest = testFile.test(file);
  const isConfig = configFile.test(file);
  const names = importedTestNames(ast);
  const visit = node => {
    if (!node) return;
    const method = isTest ? testSuppression({ node, names }) : undefined;
    if (method) add(['only', 'fit', 'fdescribe'].includes(method) ? 'focused-test' : 'skipped-test', method, node);
    if (isConfig) inspectCoverage({ node, add, source });
    for (const key of visitorKeys[node.type] ?? []) for (const child of [node[key]].flat()) visit(child);
  };
  if (isTest || isConfig) visit(ast);
  for (const comment of ast.comments) {
    const directive = suppression.exec(comment.value)?.[0];
    if (directive) add('coverage-ignore', directive.toLowerCase().replace(/\s+/g, ' '), comment);
  }
  return findings.sort((a, b) => a.line - b.line);
}

export function scanTestIntegrity({ files }) {
  return files.flatMap(scanFile);
}

export function compareTestIntegrity({ base, current }) {
  const identity = ({ file, rule, detail }) => JSON.stringify([file, rule, detail]);
  const remaining = new Map();
  for (const entry of base) remaining.set(identity(entry), (remaining.get(identity(entry)) ?? 0) + 1);
  return current.filter(entry => {
    const key = identity(entry);
    const count = remaining.get(key) ?? 0;
    remaining.set(key, count - 1);
    return count <= 0;
  });
}

function gitText({ args, root }) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

function changedFiles({ base, root }) {
  const changes = gitText({ args: ['diff', '--name-status', '--diff-filter=ACMR', '-M', '-z', base, 'HEAD'], root }).split('\u0000');
  const files = [];
  for (let index = 0; changes[index]; index += 1) {
    const status = changes[index];
    const old = changes[++index];
    const file = /^[CR]/.test(status) ? changes[++index] : old;
    if (sourceFile.test(file)) files.push({ file, prior: /^(?:A|C)/.test(status) ? undefined : old });
  }
  return files;
}

function main({ base, root }) {
  if (!/^[0-9a-f]{40}$/i.test(base)) throw new Error('Test integrity requires an exact base SHA.');
  const files = changedFiles({ base, root });
  const read = (rev, name) => gitText({ args: ['show', `${rev}:${name}`], root });
  const current = scanTestIntegrity({ files: files.map(({ file }) => ({ file, source: read('HEAD', file) })) });
  const prior = files.filter(({ prior }) => prior && sourceFile.test(prior));
  const debt = scanTestIntegrity({ files: prior.map(({ file, prior }) => ({ file, source: read(base, prior) })) });
  const growth = compareTestIntegrity({ base: debt, current });
  for (const row of growth) console.log(`${row.file}:${row.line} [${row.rule}] ${row.detail}`);
  return growth.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main({ base: process.argv[2], root: fileURLToPath(new URL('..', import.meta.url)) });
}
