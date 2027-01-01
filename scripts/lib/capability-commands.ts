/**
 * Every tool the engine declares: agent-plugin `jini-agent-tools.json` manifests, and tool-shaped
 * object literals in package sources. Each source declaration is either read or reported.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { publicPackages, workspaceResolver } from '../check-capabilities.js';
import { StaticReader, UNKNOWN, GAP, type Bindings } from './static-values.js';
import { listSourceFiles } from './walk-imports.js';

export interface ToolDeclaration {
  id: string;
  description: string;
  purpose: string;
  inputSchema: unknown;
  readOnly?: boolean;
  requiresConfirmation?: boolean;
  effect?: string;
  /** Repo-relative file that declares it. */
  file: string;
}
export interface CommandScan {
  tools: ToolDeclaration[];
  hosted?: Map<string, string[]>;
  /** Source declarations seen: manifest entries plus TypeScript sites. */
  declarations: number;
  /** Sites whose id or text only a running host knows, as `file:line`. */
  unread: { file: string; line: number }[];
}

const TEST_SOURCE = /(?:^|\/)(?:__tests__|__fixtures__|__mocks__|tests?|fixtures|testing|test-support|eval)\/|(?:^|\/)testing\.ts$|\.(?:test|spec|typecheck)\.[^.]+$/;
const TOOL_ID = /^[a-z][A-Za-z0-9]*(?:[._:-][A-Za-z0-9]+)*$/;

const propertyNames = (node: ts.ObjectLiteralExpression): Set<string> =>
  new Set(node.properties.flatMap(property => property.name ? [property.name.getText().replace(/^['"]|['"]$/g, '')] : []));

function property(node: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const item of node.properties) {
    if (item.name?.getText() !== name) continue;
    if (ts.isPropertyAssignment(item)) return item.initializer;
    if (ts.isShorthandPropertyAssignment(item)) return item.name;
  }
  return undefined;
}

/** A tool declaration names itself, describes itself, and says what it takes or what it may do. */
export function isToolDeclaration(node: ts.ObjectLiteralExpression): boolean {
  const names = propertyNames(node);
  if (!(names.has('name') || names.has('id')) || !(names.has('description') || names.has('purpose'))) return false;
  if (names.has('inputSchema') || names.has('input') || (names.has('authorization') && names.has('sideEffects'))) return true;
  const parent = node.parent;
  if (ts.isPropertyAssignment(parent) && parent.name.getText() === 'descriptor') return true;
  return ts.isCallExpression(parent) && /^define(?:Mcp)?Tool$/.test(parent.expression.getText());
}

function functionName(fn: ts.SignatureDeclaration): string | undefined {
  if (ts.isFunctionDeclaration(fn)) return fn.name?.text;
  return ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name) ? fn.parent.name.text : undefined;
}

interface Context {
  reader: StaticReader;
  calls: Map<string, ts.CallExpression[]>;
  environments: Map<ts.Node, Bindings[]>;
}
const MAX_CALLERS = 4;
const MAX_ENVIRONMENTS = 200;

/**
 * Every set of values the unbound parameters around a site can take: the items of the list a callback
 * is mapped over, the turns of a `for…of`, or the arguments at each call of a named helper.
 */
function environments(node: ts.Node, context: Context, depth = 0): Bindings[] {
  if (depth > MAX_CALLERS) return [new Map()];
  let current: ts.Node | undefined = node.parent;
  while (current && !ts.isFunctionLike(current) && !ts.isForOfStatement(current)) current = current.parent;
  if (!current) return [new Map()];
  const cached = context.environments.get(current);
  if (cached) return cached;
  // Marked first: a recursive helper must not expand itself.
  context.environments.set(current, [new Map()]);
  const found = bindingsOf(current, context, depth).slice(0, MAX_ENVIRONMENTS);
  context.environments.set(current, found);
  return found;
}

function bindingsOf(current: ts.Node, context: Context, depth: number): Bindings[] {
  const { reader, calls } = context;
  const outer = environments(current, context, depth + 1);
  if (ts.isForOfStatement(current)) return outer;
  const fn = current as ts.FunctionLikeDeclaration;
  const parent = fn.parent;
  if (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression)
    && /^(?:map|flatMap|forEach)$/.test(parent.expression.name.text) && parent.arguments[0] === fn) {
    const receiver = parent.expression.expression;
    return outer.flatMap(env => {
      const list = reader.value(receiver, env);
      if (!Array.isArray(list)) return [env];
      return list.map((item, index) => {
        const next = new Map(env);
        fn.parameters.forEach((parameter, at) => next.set(parameter, at === 0 ? item : index));
        return next;
      });
    });
  }
  const name = functionName(fn);
  const file = fn.getSourceFile().fileName;
  const sites = name ? calls.get(name) ?? [] : [];
  // A helper is matched to calls in its own file first, so two files' `tool()` helpers stay apart.
  const local = sites.filter(site => site.getSourceFile().fileName === file);
  const found: Bindings[] = [];
  // Bounded while collecting: a widely called helper would otherwise multiply out at every level.
  for (const site of local.length ? local : sites) {
    if (found.length >= MAX_ENVIRONMENTS) break;
    for (const env of environments(site, context, depth + 1).slice(0, MAX_ENVIRONMENTS - found.length)) {
      const next = new Map(env);
      fn.parameters.forEach((parameter, index) => {
        const argument = site.arguments[index];
        next.set(parameter, argument ? reader.value(argument, env) : undefined);
      });
      found.push(next);
    }
  }
  return found.length ? found : outer;
}

/** `for (const spec of SPECS)` bindings, which live on the loop variable and not on a parameter. */
function loopObjects(node: ts.ObjectLiteralExpression): ts.ForOfStatement | undefined {
  for (let current: ts.Node | undefined = node.parent; current; current = current.parent) {
    if (ts.isForOfStatement(current)) return current;
  }
  return undefined;
}

type Read = Omit<ToolDeclaration, "file">;

function readSite(node: ts.ObjectLiteralExpression, reader: StaticReader, env: Bindings): Read | undefined {
  const value = reader.value(node, env) as Record<string, unknown> | typeof UNKNOWN;
  if (value === UNKNOWN) return undefined;
  const id = value.name ?? value.id;
  const text = (input: unknown): string => typeof input === 'string' ? input : '';
  const description = text(value.description);
  const purpose = text(value.purpose);
  if (typeof id !== 'string' || !TOOL_ID.test(id) || !(description || purpose).replaceAll(GAP, '').trim()) return undefined;
  return { id, description, purpose, inputSchema: value.inputSchema ?? value.input ?? (value.properties ? {
    type: 'object', properties: value.properties, required: value.required,
  } : undefined),
    ...(typeof value.readOnly === 'boolean' ? { readOnly: value.readOnly } : {}),
    ...(typeof value.requiresConfirmation === 'boolean' ? { requiresConfirmation: value.requiresConfirmation } : {}),
    ...(typeof value.sideEffects === 'string' ? { effect: value.sideEffects } : {}),
  };
}

function siteReads(node: ts.ObjectLiteralExpression, context: Context): Read[] {
  const { reader } = context;
  const loop = loopObjects(node);
  if (loop && property(node, 'name')) return loopReads(node, loop, context);
  const direct = readSite(node, reader, new Map());
  if (direct && !direct.description.includes(GAP)) return [direct];
  const expanded = environments(node, context).flatMap(env => readSite(node, reader, env) ?? []);
  return expanded.length ? expanded : direct ? [direct] : [];
}

/** Reads a declaration inside a loop once per item, by substituting the item for the loop variable. */
function loopReads(node: ts.ObjectLiteralExpression, loop: ts.ForOfStatement, context: Context): Read[] {
  const { reader } = context;
  if (!ts.isVariableDeclarationList(loop.initializer)) return [];
  const variable = loop.initializer.declarations[0]?.name;
  if (!variable) return [];
  return environments(loop, context).flatMap(env => {
    const list = reader.value(loop.expression, env);
    if (!Array.isArray(list)) return readSite(node, reader, env) ?? [];
    return list.flatMap(item => {
      // The loop body is read as if it were a function of the loop variable.
      const parameter = ts.factory.createParameterDeclaration(undefined, undefined, variable);
      const arrow = ts.factory.createArrowFunction(undefined, undefined, [parameter], undefined, undefined, node);
      (arrow as { parent: ts.Node }).parent = node.parent;
      const original = node.parent;
      (node as { parent: ts.Node }).parent = arrow;
      try {
        return readSite(node, reader, new Map([...env, [parameter, item]])) ?? [];
      } finally {
        (node as { parent: ts.Node }).parent = original;
      }
    });
  });
}

/** Stdio plugin tools can be declared next to their launch manifest, outside a package's src folder. */
export function pluginServerCommands(repoRoot: string): CommandScan {
  const root = join(repoRoot, 'packages/agent-plugins');
  const reader = new StaticReader(workspaceResolver(publicPackages({ repoRoot })));
  const scan: CommandScan = { tools: [], declarations: 0, unread: [] };
  for (const path of listSourceFiles({ dir: root }, { includeJavaScript: true }).sort()) {
    const file = relative(repoRoot, path);
    if (!/^packages\/agent-plugins\/(?!src\/)[^/]+\/.*\.mjs$/.test(file) || TEST_SOURCE.test(file)) continue;
    const source = readFileSync(path, 'utf8');
    if (!source.includes('description') || !/inputSchema|properties/.test(source)) continue;
    const tree = reader.file(path);
    const visit = (node: ts.Node): void => {
      if (ts.isObjectLiteralExpression(node) && isPluginServerTool(node)) {
        scan.declarations++;
        const tool = readSite(node, reader, new Map());
        if (tool) scan.tools.push({ ...tool, file });
        else scan.unread.push({ file, line: tree.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }
  return scan;
}

function isPluginServerTool(node: ts.ObjectLiteralExpression): boolean {
  const names = propertyNames(node);
  return names.has('name') && names.has('description') && (names.has('inputSchema') || names.has('properties'));
}

// A host assigns the command id at mount time. Publish the tool under its factory's
// package entry instead of inventing a command that a caller could never invoke.
function recordHostedTool(node: ts.ObjectLiteralExpression, file: string, scan: CommandScan): boolean {
  if (file !== 'packages/agent-plugins/src/connect/api-keys.ts') return false;
  const fn = ts.findAncestor(node, ts.isFunctionLike);
  const name = property(node, 'name');
  const description = property(node, 'description');
  if (!fn || functionName(fn) !== 'createApiKeyTools' || !name || !ts.isIdentifier(name)
    || name.text !== 'toolId' || !description || !ts.isStringLiteral(description) || !description.text.trim()) return false;
  const hosted = scan.hosted ??= new Map();
  const entry = '@jini-ai/agent-plugins/connect';
  if (hosted.has(entry)) return false;
  hosted.set(entry, [`createApiKeyTools (host-defined id): ${description.text}`]);
  return true;
}

export function sourceCommands(repoRoot: string): CommandScan {
  const reader = new StaticReader(workspaceResolver(publicPackages({ repoRoot })));
  const paths = listSourceFiles({ dir: join(repoRoot, 'packages') }, { includeJavaScript: true }).sort()
    .filter(path => /^packages\/.+\/src\//.test(relative(repoRoot, path)) && !TEST_SOURCE.test(relative(repoRoot, path)));
  const calls = new Map<string, ts.CallExpression[]>();
  const sites: ts.ObjectLiteralExpression[] = [];
  for (const path of paths) {
    (function visit(node: ts.Node): void {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const list = calls.get(node.expression.text);
        if (list) list.push(node);
        else calls.set(node.expression.text, [node]);
      }
      if (ts.isObjectLiteralExpression(node) && isToolDeclaration(node)) sites.push(node);
      ts.forEachChild(node, visit);
    })(reader.file(path));
  }
  const scan: CommandScan = { tools: [], declarations: sites.length, unread: [] };
  const context: Context = { reader, calls, environments: new Map() };
  for (const node of sites) {
    const tree = node.getSourceFile();
    const file = relative(repoRoot, tree.fileName);
    const start = Date.now(); if (process.env.TRACE) process.stderr.write(file + " " + node.getStart() + " ");
    const reads = siteReads(node, context);
    if (process.env.TRACE) process.stderr.write((Date.now() - start) + "ms\n");
    if (!reads.length && !recordHostedTool(node, file, scan)) scan.unread.push({ file, line: tree.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
    scan.tools.push(...reads.map(read => ({ ...read, file })));
  }
  return scan;
}

/**
 * Full descriptions a registry publishes in place of the short one at the declaration, kept in their
 * own table. Read as further declarations of the same ids.
 */
const DESCRIPTION_TABLES = [{ file: 'packages/office/src/spreadsheets/tool-copy.ts', name: 'frozenDescriptions' }];

export function tableDescriptions(repoRoot: string): ToolDeclaration[] {
  const reader = new StaticReader(workspaceResolver(publicPackages({ repoRoot })));
  return DESCRIPTION_TABLES.filter(table => existsSync(join(repoRoot, table.file))).flatMap(({ file, name }) => {
    const table = reader.exported(join(repoRoot, 'index.ts'), `./${file.replace(/\.ts$/, '.js')}`, name);
    if (table === UNKNOWN || !table) throw new Error(`Cannot read ${name} in ${file}`);
    return Object.entries(table as Record<string, string>)
      .map(([id, description]) => ({ id, description, purpose: '', inputSchema: undefined, file }));
  });
}

export function manifestCommands(repoRoot: string): CommandScan {
  const root = join(repoRoot, 'packages', 'agent-plugins');
  const scan: CommandScan = { tools: [], declarations: 0, unread: [] };
  if (!existsSync(root)) return scan;
  for (const plugin of readdirSync(root).sort()) {
    const path = join(root, plugin, 'jini-agent-tools.json');
    if (!existsSync(path)) continue;
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
      tools: { name: string; description: string; purpose?: string; inputSchema?: unknown; effect?: string; sideEffects?: string }[];
    };
    for (const tool of manifest.tools) {
      scan.declarations += 1;
      scan.tools.push({ id: tool.name, description: tool.description, purpose: tool.purpose ?? '',
        inputSchema: tool.inputSchema, file: relative(repoRoot, path),
        ...((tool.sideEffects ?? tool.effect) ? { effect: (tool.sideEffects ?? tool.effect)! } : {}) });
    }
  }
  return scan;
}
