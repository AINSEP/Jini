import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createMcpHttpHandler, type McpHttpCommandSurface, type McpHttpHandlerOptions } from './adapters/mcp-http-handler.js';

type Grant = Readonly<{ id: string; label: string; scopes: readonly string[] }>;
type Options<Owner, Context> = {
  isOwner(actor: Owner): boolean | Promise<boolean>;
  /** Supply a client principal with these same scopes for any delegated calls. */
  clientContext(grant: Grant): Context | Response | Promise<Context | Response>;
  /** Unmapped tools are private. */
  scopeForTool(name: string): string | undefined;
};

function digest(key: string) {
  return createHash('sha256').update(key).digest('hex');
}

/** One host per instance. Keys live until revocation or process shutdown.
 * Pass the handler the existing host options to preserve other credentials.
 */
export function createMcpClientAccess<Owner, Context>(options: Options<Owner, Context>) {
  const grants = new Map<string, Grant>();

  function handler(surface: McpHttpCommandSurface<Context>, host: McpHttpHandlerOptions<Context>) {
    const existing = createMcpHttpHandler(surface, host);
    return async (request: Request) => {
      const header = request.headers.get('authorization') ?? '';
      if (!/^Bearer +jini_mcp_/iu.test(header)) return existing(request);
      const grant = grants.get(digest(header.replace(/^Bearer +/iu, '')));
      if (!grant) return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });
      const providerTools = surface.providerTools.filter(({ id }) => {
        const scope = options.scopeForTool(id);
        return scope !== undefined && grant.scopes.includes(scope);
      });
      const allowed = new Set(providerTools.map(tool => tool.id));
      return createMcpHttpHandler<Context>({
        ...surface, providerTools,
        call(input, context) {
          if (!allowed.has(input.name)) return { isError: true, content: [{ type: 'text', text: 'Tool outside client scope.' }] };
          return surface.call(input, context);
        },
      }, { ...host, resolveContext: () => options.clientContext(grant) })(request);
    };
  }

  return {
    handler,
    async create({ actor, label, scopes }: { actor: Owner; label: string; scopes: readonly string[] }) {
      if (!await options.isOwner(actor)) throw new Error("MCP client management is owner only.");
      const key = 'jini_mcp_' + randomBytes(32).toString('base64url');
      const grant = Object.freeze({ id: randomUUID(), label, scopes: Object.freeze([...new Set(scopes)]) });
      grants.set(digest(key), grant);
      return { key, grant };
    },
    async list({ actor }: { actor: Owner }) {
      if (!await options.isOwner(actor)) throw new Error("MCP client management is owner only.");
      return [...grants.values()];
    },
    async revoke({ actor, id }: { actor: Owner; id: string }) {
      if (!await options.isOwner(actor)) throw new Error("MCP client management is owner only.");
      for (const [hash, grant] of grants) if (grant.id === id) return grants.delete(hash);
      return false;
    },
  };
}
