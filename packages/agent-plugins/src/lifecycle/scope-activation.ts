/**
 * @file The per-scope "off" record that sits beside `activations.json`. A scope is an opaque string the
 * host chooses (one of its apps, sections or surfaces) sharing one workspace's installed plugins.
 *
 * A scope can only turn a plugin off: off for the workspace means off in every scope, and nothing here
 * can switch on a plugin the workspace record has off. So the file stores off entries only, and a
 * leftover entry can at worst keep a plugin off.
 *
 * This module parses and edits the document. `activation.ts` owns the writes: they take the same file
 * lock and atomic-rename path as `activations.json`, whose format is unchanged.
 */
import path from "node:path";
import { errorMessageOf } from "@jini-ai/core/primitives";

export const SCOPE_ACTIVATIONS_FILENAME = "scope-activations.json";

/** Who turned one plugin off for one scope, and when. Audit breadcrumb, never authorization. */
export interface AgentPluginScopeOffRecord {
  readonly updatedBy: string;
  readonly updatedAt: string;
}

export interface AgentPluginScopeEntry {
  readonly off: Readonly<Record<string, unknown>>;
}

export type AgentPluginScopes = Readonly<Record<string, AgentPluginScopeEntry>>;

/**
 * The scope record exists but cannot be read, parsed or shape-checked, so nothing was rewritten and
 * every scoped capability check is denied. It is not a subclass of the activation record's error, so
 * a handler that must cover both checks both. `message` names the host path: server-side logs only.
 */
export class AgentPluginScopeActivationsUnreadableError extends Error {
  readonly filePath: string;
  readonly reason: string;
  constructor({ filePath, reason }: { readonly filePath: string; readonly reason: string }) {
    super(
      `agent-plugin scope activation: ${reason} (${filePath}). The file was left untouched and nothing was written. ` +
        "Until it is repaired, Agent Plugin calls made for a scope are refused and no Agent Plugin can be switched " +
        "for a scope or uninstalled. To recover, fix the JSON by hand; or stop the host and move the file aside, " +
        "which turns every plugin back on in every scope where the workspace has it on.",
    );
    this.filePath = filePath;
    this.reason = reason;
    this.name = "AgentPluginScopeActivationsUnreadableError";
  }
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An empty scope would be a silent "no scope" at one call site and a real key at another. */
export function assertPluginScope(pluginScope: string): void {
  if (typeof pluginScope !== "string" || pluginScope.length === 0) {
    throw new Error("agent-plugin scope activation: a plugin scope must be a non-empty string");
  }
}

function extractScopes(value: unknown): AgentPluginScopes | undefined {
  if (!isPlainObject(value) || value.version !== 1 || !isPlainObject(value.scopes)) return undefined;
  const malformed = Object.values(value.scopes).some(entry => !isPlainObject(entry) || !isPlainObject(entry.off));
  return malformed ? undefined : value.scopes as AgentPluginScopes;
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

/**
 * The strict read used by every reader and writer: a missing file means nothing is off.
 * @throws {AgentPluginScopeActivationsUnreadableError} The file exists but cannot be read.
 * @complexity One file read plus one `JSON.parse` in the file's size.
 */
export async function readScopesStrict(
  { workspaceRoot, readFile }: { readonly workspaceRoot: string; readonly readFile: (filePath: string, encoding: "utf8") => Promise<string> },
): Promise<AgentPluginScopes> {
  const filePath = path.join(workspaceRoot, SCOPE_ACTIVATIONS_FILENAME);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(filePath, "utf8"));
  } catch (error) {
    if (isMissingFile(error)) return {};
    throw new AgentPluginScopeActivationsUnreadableError({ filePath, reason: `${SCOPE_ACTIVATIONS_FILENAME} could not be read (${errorMessageOf({ error })})` });
  }
  const scopes = extractScopes(parsed);
  if (scopes === undefined) {
    throw new AgentPluginScopeActivationsUnreadableError({ filePath, reason: `${SCOPE_ACTIVATIONS_FILENAME} is not a version 1 scope activations document` });
  }
  return scopes;
}

// Own-property reads: "constructor" passes the plugin-id grammar and "__proto__" is a legal scope string.
function offEntries(scopes: AgentPluginScopes, pluginScope: string): Readonly<Record<string, unknown>> {
  return Object.hasOwn(scopes, pluginScope) ? scopes[pluginScope]!.off : {};
}

export function disabledPluginIds(scopes: AgentPluginScopes, pluginScope: string): ReadonlySet<string> {
  return new Set(Object.keys(offEntries(scopes, pluginScope)));
}

function without<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));
}

/**
 * The document with one scope's off list replaced; an empty list drops the scope.
 * Computed keys and `Object.fromEntries` define own properties, so "__proto__" stays ordinary data.
 */
function withOffEntries(scopes: AgentPluginScopes, pluginScope: string, off: Readonly<Record<string, unknown>>): AgentPluginScopes {
  return Object.keys(off).length === 0 ? without(scopes, pluginScope) : { ...scopes, [pluginScope]: { off } };
}

/** @returns The edited document, or `undefined` when the plugin already is as asked. */
export function switchPluginForScope(
  { scopes, pluginScope, pluginId, record }: {
    readonly scopes: AgentPluginScopes;
    readonly pluginScope: string;
    readonly pluginId: string;
    /** The off entry to write, or `undefined` to remove it. */
    readonly record: AgentPluginScopeOffRecord | undefined;
  },
): AgentPluginScopes | undefined {
  const off = offEntries(scopes, pluginScope);
  if (record !== undefined) return withOffEntries(scopes, pluginScope, { ...off, [pluginId]: record });
  return Object.hasOwn(off, pluginId) ? withOffEntries(scopes, pluginScope, without(off, pluginId)) : undefined;
}

/** @returns The document without the plugin in any scope, or `undefined` when no scope lists it. */
export function removePluginFromScopes(scopes: AgentPluginScopes, pluginId: string): AgentPluginScopes | undefined {
  let next: AgentPluginScopes | undefined;
  for (const pluginScope of Object.keys(scopes)) {
    next = switchPluginForScope({ scopes: next ?? scopes, pluginScope, pluginId, record: undefined }) ?? next;
  }
  return next;
}
