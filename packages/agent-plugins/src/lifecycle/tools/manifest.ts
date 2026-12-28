/**
 * @file Parses an Agent Plugin's tool contribution file: the data half of an executable tool.
 * Name, description, effect class and input schema are declared as reviewable data so the host can
 * list, namespace and validate a tool without running plugin code; only `module` points at code.
 * Pure: no I/O. A file that fails any rule is refused whole, so a plugin never ships half its tools.
 */
import type { ToolMetadata } from '@jini-ai/core';
import { readToolSearchMetadata } from '../../core/tool-search-metadata.js';
import type { PluginContributionParseResult } from '../contribution-loader.js';

export type AgentPluginToolEffect = import("@jini-ai/core/contracts/site/agent-plugins-admin-surfaces").AgentPluginToolEffect;

/** One declared tool. `name` is local; the host namespaces it as `p_<plugin>__<name>`.
 * Manifest keys are additive. Consumers must ignore unknown keys at the file and tool levels.
 */
export interface AgentPluginToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly purpose?: string;
  readonly usageNotes?: string;
  readonly keywords?: string;
  readonly metadata?: Pick<ToolMetadata, 'title' | 'search'>;
  readonly effect: AgentPluginToolEffect;
  readonly sideEffects?: 'spends-money';
  /** Contained host module (`.mjs`) or isolated tool script (`.tool.js`). */
  readonly module: string;
  /** JSON Schema (2020-12) for the tool input; must describe an object. */
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

const NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_MODULE_PATH = 256;
const EFFECTS: ReadonlySet<unknown> = new Set(['read', 'write', 'destructive']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Check the schema contract. @complexity O(1). */
function checkedManifestSchema(schema: unknown): Readonly<Record<string, unknown>> | string {
  if (!isRecord(schema) || schema.type !== 'object') return 'inputSchema must be a JSON Schema describing an object';
  return schema;
}

/** Why a description is unusable, or undefined. @complexity O(1). */
function descriptionProblem(name: string, description: unknown): string | undefined {
  if (typeof description === 'string' && description.trim()) return undefined;
  return `tool '${name}' needs a non-empty description`;
}

export function isSandboxedToolPath(module: string): boolean {
  return module.endsWith('.tool.js');
}

/** Why a module path is unusable here, or undefined; containment is checked on disk at import. @complexity O(1). */
function moduleProblem(name: string, module: unknown): string | undefined {
  if (typeof module === 'string' && module.length <= MAX_MODULE_PATH && (module.endsWith('.mjs') || isSandboxedToolPath(module))) return undefined;
  return `tool '${name}' module must be a .mjs or .tool.js path inside the plugin`;
}

/** Why one declaration's scalar fields are invalid, or undefined. @complexity O(1). */
function fieldProblem(entry: Record<string, unknown>): string | undefined {
  const { name } = entry;
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) return 'a tool name must be lower snake case, at most 64 characters';
  const effectProblem = EFFECTS.has(entry.effect) ? undefined : `tool '${name}' effect must be read, write or destructive`;
  // Spending is a write even when the existing effect also selects an approval family.
  const spendProblem = entry.sideEffects === 'spends-money' && entry.effect === 'read'
    ? `TOOL_SPEND_DECLARATION_INVALID: tool '${name}' spends money and must declare a write or destructive effect`
    : undefined;
  return descriptionProblem(name, entry.description) ?? effectProblem ?? spendProblem ?? moduleProblem(name, entry.module);
}

function readDiscoveryText({ purpose, usageNotes, keywords }: Record<string, unknown>) {
  // Optional discovery copy from older and newer manifests can be projected independently.
  return {
    ...(typeof purpose === 'string' ? { purpose } : {}),
    ...(typeof usageNotes === 'string' ? { usageNotes } : {}),
    ...(typeof keywords === 'string' ? { keywords } : {}),
  };
}

/** One declaration, or why it is refused. Unknown keys are ignored. @complexity O(1). */
function parseEntry(entry: unknown): AgentPluginToolDescriptor | string {
  if (!isRecord(entry)) return 'every tool declaration must be an object';
  const problem = fieldProblem(entry);
  if (problem) return problem;
  const name = entry.name as string;
  const inputSchema = checkedManifestSchema(entry.inputSchema);
  if (typeof inputSchema === 'string') return inputSchema;
  const metadata = readToolSearchMetadata(entry.metadata);
  return Object.freeze({
    ...readDiscoveryText(entry),
    ...(metadata === undefined ? {} : { metadata }),
    ...(entry.sideEffects === 'spends-money' && { sideEffects: 'spends-money' as const }),
    name, description: entry.description as string, effect: entry.effect as AgentPluginToolEffect,
    module: entry.module as string, inputSchema,
  });
}

/** The declaration list from the raw file, or why the file is refused. @complexity O(n) file size. */
function declarations(raw: string): readonly unknown[] | string {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return 'not valid JSON'; }
  if (!isRecord(value) || value.schemaVersion !== 1) return 'schemaVersion must be 1';
  const { tools } = value;
  if (!Array.isArray(tools) || tools.length === 0) return 'tools must list at least one declaration';
  return tools;
}

/**
 * Parses the raw contribution file. A local name declared twice is refused (duplicate id).
 * @param required.raw - The file text as read from a trusted package.
 * @returns Descriptors in declaration order, or the reason the whole file is refused.
 * @complexity O(t^2 + s) for t declarations and s total schema size.
 */
export function parseAgentPluginToolsFile(required: { readonly raw: string }, _optional: Record<string, never> = {}): PluginContributionParseResult<AgentPluginToolDescriptor> {
  const tools = declarations(required.raw);
  if (typeof tools === 'string') return { ok: false, reason: tools };
  const descriptors: AgentPluginToolDescriptor[] = [];
  for (const entry of tools) {
    const parsed = parseEntry(entry);
    if (typeof parsed === 'string') return { ok: false, reason: parsed };
    if (descriptors.some(existing => existing.name === parsed.name)) return { ok: false, reason: `tool '${parsed.name}' is declared more than once` };
    descriptors.push(parsed);
  }
  return { ok: true, descriptors };
}
