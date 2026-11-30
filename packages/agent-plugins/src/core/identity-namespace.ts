/** Existing installed copies remain readable through at least this date; removal requires an
 * explicit release decision, never a clock-based refusal to load a plugin. */
export interface LegacyAgentPluginIdentity {
  readonly namespace: string;
  readonly warning: string;
}

export interface AgentPluginIdentityReadOptions {
  readonly identityNamespace?: string | undefined;
  readonly legacyIdentity?: LegacyAgentPluginIdentity | undefined;
}

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Explicit unrelated namespaces retain their isolation; omitted names select portable metadata. */
export function isPortableAgentPluginNamespace({ namespace }: { readonly namespace?: string | undefined }, { legacyIdentity }: Pick<AgentPluginIdentityReadOptions, "legacyIdentity"> = {}): boolean {
  return namespace === undefined || namespace === 'jini' || namespace === legacyIdentity?.namespace;
}

/** Selects the portable identity key without changing explicit host isolation.
 * Legacy manifests remain readable only when no namespace was requested and `jini` is absent.
 * A present malformed extension is left to the identity validator rather than bypassed.
 * @returns The namespace to pass to the shared identity and metadata readers.
 * @complexity O(1) time and space; no I/O or manifest mutation.
 */
export function resolveAgentPluginIdentityNamespace(
  { value }: { readonly value: unknown },
  { identityNamespace, legacyIdentity }: AgentPluginIdentityReadOptions = {},
): string {
  // The legacy key names the same portable metadata, so a declared canonical `jini` copy wins.
  if (legacyIdentity !== undefined && identityNamespace === legacyIdentity.namespace && isObject(value) && isObject(value.extensions) && Object.hasOwn(value.extensions, 'jini')) return 'jini';
  if (identityNamespace !== undefined) return identityNamespace;
  return defaultIdentityNamespace({ value }, { legacyIdentity });
}

/** The namespace a manifest selects when the host requested none: `jini` unless only the legacy key is present.
 * @complexity O(1) time and space; no I/O or manifest mutation. */
function defaultIdentityNamespace({ value }: { readonly value: unknown }, { legacyIdentity }: Pick<AgentPluginIdentityReadOptions, "legacyIdentity"> = {}): string {
  if (!isObject(value) || !isObject(value.extensions)) return 'jini';
  const extensions = value.extensions;
  if (Object.hasOwn(extensions, 'jini')) return 'jini';
  // Compatibility only: existing published manifests used this product's extension key.
  return legacyIdentity !== undefined && Object.hasOwn(extensions, legacyIdentity.namespace) ? legacyIdentity.namespace : 'jini';
}

/** Select an extension without requiring a complete manifest, for preboot metadata readers.
 * @complexity O(1); no I/O or mutation. */
export function readAgentPluginPortableExtension(
  required: { readonly value: unknown },
  optional: AgentPluginIdentityReadOptions = {},
): Readonly<Record<string, unknown>> | undefined {
  const namespace = resolveAgentPluginIdentityNamespace(required, optional);
  const value = required.value;
  if (!isObject(value) || !isObject(value.extensions) || !Object.hasOwn(value.extensions, namespace)) return undefined;
  const extension = value.extensions[namespace];
  return isObject(extension) ? extension : undefined;
}

/** Diagnostics are returned to the host so it can choose its normal warning surface. */
export function readAgentPluginCompatibilityWarnings(
  required: { readonly value: unknown },
  optional: AgentPluginIdentityReadOptions = {},
): readonly string[] {
  return optional.legacyIdentity !== undefined && isPortableAgentPluginNamespace({ namespace: optional.identityNamespace }, optional) && resolveAgentPluginIdentityNamespace(required, optional) === optional.legacyIdentity.namespace
    ? [optional.legacyIdentity.warning] : [];
}

/** Lifecycle host names identify effects and packaging; portable metadata remains portable.
 * A declared canonical key wins; explicit custom metadata keeps its isolation from legacy keys.
 * A valid legacy object remains the fallback for hosts without their own declaration. */
export function resolveAgentPluginLifecycleNamespace(
  { value, extensionNamespace }: { readonly value: unknown; readonly extensionNamespace: string },
  { legacyIdentity }: Pick<AgentPluginIdentityReadOptions, "legacyIdentity"> = {},
): string {
  if (!isObject(value) || !isObject(value.extensions)) return extensionNamespace;
  const extensions = value.extensions;
  if (Object.hasOwn(extensions, 'jini')) return 'jini';
  if (keepsLifecycleNamespace({ extensions, extensionNamespace, legacyIdentity })) return extensionNamespace;
  return legacyIdentity !== undefined && Object.hasOwn(extensions, legacyIdentity.namespace) ? legacyIdentity.namespace : extensionNamespace;
}

function keepsLifecycleNamespace({ extensions, extensionNamespace, legacyIdentity }: {
  extensions: Readonly<Record<string, unknown>>;
  extensionNamespace: string;
  legacyIdentity: LegacyAgentPluginIdentity | undefined;
}): boolean {
  if (isPortableAgentPluginNamespace({ namespace: extensionNamespace }, { legacyIdentity })) return false;
  return Object.hasOwn(extensions, extensionNamespace) || legacyIdentity === undefined || !isObject(extensions[legacyIdentity.namespace]);
}

type LegacyMcpField = 'authMode' | 'defaultTools' | 'tokenAuth' | 'renamedTools';

export interface LegacyMcpAliases {
  readonly names: Readonly<Partial<Record<LegacyMcpField, string>>>;
  readonly warning: string;
}

const CANONICAL_MCP_KEYS = ['authMode', 'defaultTools', 'tokenAuth', 'renamedTools'] as const;

/** Translate installed legacy MCP entries without granting read trust from transport data.
 * Portable names take precedence even when malformed, leaving validation to the shared parser.
 * @complexity O(k), bounded by the default-tools declaration. */
export function readCompatibleAgentPluginServerMetadata(
  { value, server }: { readonly value: Readonly<Record<string, unknown>>; readonly server: Readonly<Record<string, unknown>> },
  { legacyMcpAliases }: { readonly legacyMcpAliases?: LegacyMcpAliases | undefined } = {},
): Readonly<Record<string, unknown>> {
  return Object.fromEntries(CANONICAL_MCP_KEYS.map(key => {
    const legacyKey = legacyMcpAliases?.names[key];
    // Legacy adapters treated null aliases as absent; canonical null stays malformed.
    const declared = value[key] !== undefined ? value[key] : (legacyKey === undefined ? undefined : value[legacyKey] ?? undefined);
    const inline = server[key] !== undefined ? server[key] : (legacyKey === undefined ? undefined : server[legacyKey]);
    return [key, declared !== undefined ? declared : inlineMetadata({ key, value: inline })];
  }));
}

/** Whether compatibility aliases were read, for the MCP parser's returned diagnostics. */
export function hasLegacyAgentPluginServerMetadata(
  { value, server }: { readonly value: Readonly<Record<string, unknown>>; readonly server: Readonly<Record<string, unknown>> },
  { legacyMcpAliases }: { readonly legacyMcpAliases?: LegacyMcpAliases | undefined } = {},
): boolean {
  // With exactOptionalPropertyTypes, present alias entries are strings; absent keys are not values.
  return Object.values(legacyMcpAliases?.names ?? {}).some(k => Object.hasOwn(value, k!) || Object.hasOwn(server, k!));
}

/** Transport declarations keep sign-in defaults, but reviewed reads require plugin.json metadata. */
function inlineMetadata({ key, value }: { readonly key: string; readonly value: unknown }): unknown {
  return key === 'defaultTools' && isObject(value)
    ? Object.fromEntries(Object.entries(value).filter(([name]) => name !== 'read')) : value;
}
