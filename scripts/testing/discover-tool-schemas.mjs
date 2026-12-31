/**
 * Prints every built-in tool's input schema as one JSON line, for the provider schema test.
 * Run after a workspace build. It imports built modules and calls tool factories with inert stand-ins,
 * so it runs in its own process: a factory that loops cannot take the test runner with it.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packages = fileURLToPath(new URL('../../packages/', import.meta.url));
const SKIPPED_DIRS = new Set(['node_modules', '__tests__', '__mocks__', 'test', 'tests', 'src', 'bin', 'fixtures', 'testing']);
const FACTORY = /^(build|create|get|make|define)\w*(Tool|Registration|Catalog)/;
const found = new Map();

/** Answers any property read or call with another stand-in, which is enough to construct a tool definition. */
function inert() {
  return new Proxy(function standIn() {}, {
    get: (_target, key) => {
      if (key === 'then') return undefined;
      if (key === Symbol.toPrimitive) return () => 'x';
      if (key === Symbol.iterator) return function* empty() {};
      return inert();
    },
    apply: () => inert(),
    construct: () => inert(),
  });
}

function record(value, where) {
  const schema = value.inputSchema ?? value.descriptor?.inputSchema;
  const id = value.id ?? value.name ?? value.descriptor?.id;
  if (!schema || typeof schema !== 'object' || typeof id !== 'string') return false;
  found.set(`${where}:${id}`, schema);
  return true;
}

function walk(value, where, depth = 0, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value) || depth > 5) return;
  seen.add(value);
  if (record(value, where)) return;
  const children = Array.isArray(value) || value instanceof Map ? value.values() : Object.values(value);
  for (const child of children) walk(child, where, depth + 1, seen);
}

function construct(factory) {
  for (const args of [[inert()], [inert(), inert()]]) {
    try {
      const made = factory(...args);
      if (made && !made.then) return made;
      made?.catch(() => {});
    } catch {
      // A factory that needs a real dependency contributes nothing here; the floor in the test notices a collapse.
    }
  }
  return undefined;
}

function sources(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : sources(path);
    if (!/\.(mjs|js|json)$/.test(entry.name) || entry.name.endsWith('.min.js')) return [];
    return readFileSync(path, 'utf8').includes('inputSchema') ? [path] : [];
  });
}

/** Published output only: `dist` for compiled packages, plus the plugin folders that ship their tools as files. */
function roots() {
  return readdirSync(packages, { withFileTypes: true }).filter(entry => entry.isDirectory()).flatMap(entry => {
    if (entry.name === 'agent-plugins') return [join(packages, entry.name)];
    try {
      readdirSync(join(packages, entry.name, 'dist'));
      return [join(packages, entry.name, 'dist')];
    } catch {
      return [];
    }
  });
}

async function collect(path) {
  const where = relative(packages, path);
  if (path.endsWith('.json')) return walk(JSON.parse(readFileSync(path, 'utf8')), where);
  let module;
  try {
    module = await import(pathToFileURL(path).href);
  } catch {
    return undefined; // Browser-only and optional-peer modules cannot load under Node.
  }
  for (const [name, value] of Object.entries(module)) {
    walk(typeof value === 'function' ? (FACTORY.test(name) ? construct(value) : undefined) : value, where);
  }
  return undefined;
}

for (const path of roots().flatMap(sources)) await collect(path);
process.stdout.write(`\n${JSON.stringify([...found])}\n`, () => process.exit(0));
