/**
 * Loads benchmark data from a directory laid out as `catalogs/<app>.json` + `queries/<app>.jsonl`.
 * A catalog file is either a bare array of tools or an object with a `tools` array (other fields,
 * such as the extraction method, are carried through as metadata). Labels that name a tool the
 * catalog does not contain fail the load: a typo in a label would otherwise score as an engine miss.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { QUERY_KINDS, type EvalApp, type EvalQuery, type EvalTool, type QueryKind } from './types.js';

export interface LoadedApp extends EvalApp {
  readonly meta: Readonly<Record<string, unknown>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown, field: string, where: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new Error(`${where}: "${field}" must be a string`);
  return value;
}

function parseTool(raw: unknown, where: string): EvalTool {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id) throw new Error(`${where}: tool needs a non-empty string "id"`);
  if (typeof raw.description !== 'string') throw new Error(`${where}: tool "${raw.id}" needs a string "description"`);
  const title = optionalString(raw.title, 'title', where);
  const keywords = optionalString(raw.keywords, 'keywords', where);
  const usageNotes = optionalString(raw.usageNotes, 'usageNotes', where);
  return {
    id: raw.id, description: raw.description,
    ...(title === undefined ? {} : { title }),
    ...(keywords === undefined ? {} : { keywords }),
    ...(usageNotes === undefined ? {} : { usageNotes }),
    ...(raw.inputSchema === undefined ? {} : { inputSchema: raw.inputSchema }),
  };
}

export function parseCatalog(text: string, where: string): { tools: EvalTool[]; meta: Record<string, unknown> } {
  const raw: unknown = JSON.parse(text);
  const list = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.tools) ? raw.tools : null;
  if (!list) throw new Error(`${where}: expected an array of tools or an object with a "tools" array`);
  const tools = list.map((tool, index) => parseTool(tool, `${where} tools[${index}]`));
  const seen = new Set<string>();
  for (const { id } of tools) {
    if (seen.has(id)) throw new Error(`${where}: duplicate tool id "${id}"`);
    seen.add(id);
  }
  const meta = isRecord(raw) ? Object.fromEntries(Object.entries(raw).filter(([key]) => key !== 'tools')) : {};
  return { tools, meta };
}

function idList(value: unknown, field: string, where: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string')) throw new Error(`${where}: "${field}" must be an array of tool ids`);
  return value as string[];
}

function parseQuery(raw: unknown, where: string): EvalQuery {
  if (!isRecord(raw) || typeof raw.query !== 'string' || !raw.query.trim()) throw new Error(`${where}: needs a non-empty "query"`);
  if (!QUERY_KINDS.includes(raw.kind as QueryKind)) throw new Error(`${where}: "kind" must be one of ${QUERY_KINDS.join(', ')}`);
  const expected = idList(raw.expected, 'expected', where) ?? [];
  const kind = raw.kind as QueryKind;
  if ((kind === 'unsupported') !== (expected.length === 0)) {
    throw new Error(`${where}: kind "unsupported" and an empty "expected" must go together`);
  }
  const acceptable = idList(raw.acceptable, 'acceptable', where);
  const siblings = idList(raw.siblings, 'siblings', where);
  const note = optionalString(raw.note, 'note', where);
  return {
    query: raw.query, expected, kind,
    ...(acceptable === undefined ? {} : { acceptable }),
    ...(siblings === undefined ? {} : { siblings }),
    ...(note === undefined ? {} : { note }),
  };
}

export function parseQueries(text: string, where: string): EvalQuery[] {
  return text.split('\n').flatMap((line, index) => line.trim() ? [parseQuery(JSON.parse(line), `${where}:${index + 1}`)] : []);
}

/** Every labeled id must exist; a sibling must not also be a correct answer. */
export function labelProblems(app: EvalApp): string[] {
  const ids = new Set(app.tools.map(tool => tool.id));
  return app.queries.flatMap(query => {
    const correct = new Set([...query.expected, ...(query.acceptable ?? [])]);
    const unknown = [...correct, ...(query.siblings ?? [])].filter(id => !ids.has(id)).map(id => `unknown tool "${id}"`);
    const overlap = (query.siblings ?? []).filter(id => correct.has(id)).map(id => `"${id}" is both correct and a sibling`);
    return [...unknown, ...overlap].map(problem => `${app.app}: "${query.query}": ${problem}`);
  });
}

/** Read every app that has both a catalog and a query file; throws listing all bad labels at once. */
export function loadDataset(dir: string): LoadedApp[] {
  const catalogDir = join(dir, 'catalogs');
  const queryDir = join(dir, 'queries');
  if (!existsSync(catalogDir) || !existsSync(queryDir)) throw new Error(`${dir}: needs catalogs/ and queries/ subdirectories`);
  const apps = readdirSync(catalogDir).filter(name => name.endsWith('.json')).sort().flatMap(name => {
    const app = basename(name, '.json');
    const queryFile = join(queryDir, `${app}.jsonl`);
    if (!existsSync(queryFile)) return [];
    const { tools, meta } = parseCatalog(readFileSync(join(catalogDir, name), 'utf8'), name);
    return [{ app, tools, meta, queries: parseQueries(readFileSync(queryFile, 'utf8'), `${app}.jsonl`) }];
  });
  if (apps.length === 0) throw new Error(`${dir}: no app has both catalogs/<app>.json and queries/<app>.jsonl`);
  const problems = apps.flatMap(labelProblems);
  if (problems.length > 0) throw new Error(`label problems:\n  ${problems.join('\n  ')}`);
  return apps;
}
