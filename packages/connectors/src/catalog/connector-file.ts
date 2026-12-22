import { z } from 'zod';
import { ConnectorError } from '../core/errors.js';
import { assertConnectorHttpsUrl } from '../core/url.js';
import type { ConnectorListing } from '../ports/index.js';
import { normalizeEntry, RegistryServerEntrySchema } from './normalize.js';
import { listingFromUrl } from './url.js';

export const SERVER_SCHEMA = 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json';

const authMode = z.enum(['oauth', 'headers', 'none']);
const localConfig = z.looseObject({
  command: z.string().trim().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
});
const remoteConfig = z.looseObject({
  url: z.string().trim().min(1),
  type: z.enum(['http', 'streamable-http', 'sse']).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  auth: authMode.optional(),
});
const clientConfig = z.object({
  mcpServers: z.record(z.string().min(1), z.union([remoteConfig, localConfig])),
});
const packageEntry = z.looseObject({
  registryType: z.string().min(1),
  identifier: z.string().min(1),
  transport: z.looseObject({ type: z.string().min(1) }),
});
const fileServer = z.looseObject({
  ...RegistryServerEntrySchema.shape,
  $schema: z.string().optional(),
  description: z.string().trim().min(1),
  remotes: z.array(z.looseObject({
    type: z.enum(['streamable-http', 'sse']),
    url: z.string().min(1),
    headers: z.array(z.union([z.string().min(1), z.looseObject({ name: z.string().min(1) })])).optional(),
  })).optional(),
  packages: z.array(packageEntry).optional(),
  _meta: z.looseObject({ 'ai.jini/stdio': localConfig.optional(), 'ai.jini/auth': authMode.optional() }).optional(),
}).refine(
  (server) => Boolean(server.remotes?.length || server.packages?.length || server._meta?.['ai.jini/stdio']),
  'Provide at least one remote or package',
);

export type ConnectorServerFile = z.input<typeof fileServer>;
export interface ConnectorFilePreview {
  readonly server: ConnectorServerFile;
  readonly listing: ConnectorListing;
}

function parseShape<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  // Report the failing location without echoing potentially private config values.
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.join('.') || 'server';
    throw new ConnectorError({
      code: 'CONNECTOR_FILE_INVALID_SERVER',
      message: `Invalid connector field "${field}": ${issue?.message ?? 'unexpected value'}`,
    });
  }
  return parsed.data;
}

export function previewServerFile(value: unknown): ConnectorFilePreview {
  const validated = parseShape(fileServer, value);
  // A file can offer fallback remotes even though a listing displays its first endpoint.
  validated.remotes?.forEach(({ url }) => assertConnectorHttpsUrl({ url }));
  const server = { ...validated, $schema: validated.$schema ?? SERVER_SCHEMA };
  const stated = validated._meta?.['ai.jini/auth'];
  const listing = normalizeEntry({ entry: server });
  return { server, listing: { ...listing, ...(stated === undefined ? {} : { auth: stated }), source: 'folder' } };
}

function clientServer(name: string, config: z.infer<typeof remoteConfig> | z.infer<typeof localConfig>): ConnectorServerFile {
  const common = { name: `local.jini/${name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}`, title: name, description: name, version: '0.0.0' };
  const remote = remoteConfig.safeParse(config);
  // Client stdio commands have no generic registry package equivalent. Preserve the launch config in metadata.
  if (!remote.success) return { ...common, _meta: { 'ai.jini/stdio': parseShape(localConfig, config) } };
  const { type, url, headers = {}, auth } = remote.data;
  return {
    ...common,
    ...(auth === undefined ? {} : { _meta: { 'ai.jini/auth': auth } }),
    remotes: [{
      type: type === 'sse' ? 'sse' : 'streamable-http',
      url,
      headers: Object.entries(headers).map(([name, value]) => ({ name, value, isSecret: true })),
    }],
  };
}

export function parseConnectorFile(text: string): ConnectorFilePreview[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new ConnectorError({ code: 'CONNECTOR_FILE_INVALID_JSON', message: 'Expected a valid JSON connector object', cause });
  }
  return previewConnectorValue(value);
}

/** The already-parsed form of {@link parseConnectorFile}, for definitions a host holds as objects. */
export function previewConnectorValue(value: unknown): ConnectorFilePreview[] {
  // A client block may define several independent connectors.
  if (typeof value === 'object' && value !== null && 'mcpServers' in value) {
    const { mcpServers } = parseShape(clientConfig, value);
    // An empty config contributes no connector rows.
    return Object.entries(mcpServers).map(([name, config]) => previewServerFile(clientServer(name, config)));
  }
  return [previewServerFile(value)];
}

/** Parse pasted JSON or an MCP URL into the same file format the folder consumes. */
export function parseConnectorInput(text: string): ConnectorFilePreview[] {
  const input = text.trim();
  // JSON-looking input should report JSON syntax errors rather than URL errors.
  if (/^[{\[]/.test(input)) return parseConnectorFile(input);
  const listing = listingFromUrl({ url: input });
  const endpoint = new URL(listing.remoteUrl ?? input);
  const path = endpoint.pathname.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-|-$/g, '');
  return [previewServerFile({
    name: `${endpoint.hostname}/${path || 'mcp'}`,
    title: listing.title,
    description: `MCP server at ${listing.publisher}`,
    version: listing.version,
    remotes: [{ type: 'streamable-http', url: endpoint.href }],
  })];
}

export type SaveConnectorFiles = (servers: readonly ConnectorServerFile[]) => Promise<void>;
