import { definePack, defineTool, ToolInputError, type Principal, type ToolRegistration } from '@jini-ai/core';
import { memoryRoutes, type MemoryHttpDeps } from '@jini-ai/daemon/http';
import { mountBuiltinRoutes, requireOptions } from './builtin-feature-routes.js';
import { defineJiniFeature, type JiniFeature } from './feature.js';

export type MemoryFeatureOptions = MemoryHttpDeps & {
  /** The only authenticated principal that can write to this store through an agent tool. */
  readonly rememberPrincipalId?: string;
};

const titleLimit = 120;
const bodyLimit = 8_000;

function memoryText(input: unknown, key: 'title' | 'text', limit: number): string {
  const value = (input as Record<string, unknown> | null | undefined)?.[key];
  if (typeof value !== 'string' || !value.trim() || value.length > limit) {
    throw new ToolInputError({ message: `Provide a non-empty ${key} of at most ${limit} characters.` });
  }
  return value.trim();
}

export function createMemoryRememberRegistration({ notes, dataDir, principalId }: Pick<MemoryHttpDeps, 'notes' | 'dataDir'> & {
  principalId: string;
}): ToolRegistration | undefined {
  const createEntry = notes.createEntry?.bind(notes);
  // Older stores cannot promise an atomic create without overwriting another note.
  if (!createEntry) return undefined;
  return {
    descriptor: defineTool({
      id: 'memory_remember',
      purpose: 'Save a fact or preference the user explicitly wants you to remember across chats.',
      description: `Write a durable entry in assistant memory.
Use when: The user asks you to remember a fact or preference for future chats.
Don't use when: The user asks to create a page, a site note, or wants you to store a password, token or other secret.
Arguments: title is a short subject, and text is the fact or preference to remember.
Returns: The saved entry ID and title.
Side effects: Creates an assistant memory entry.
Fails when: Memory is off, the title already exists, or the entry cannot be saved.`,
      keywords: 'remember this, assistant memory, personal preference, future chats',
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['title', 'text'],
        properties: { title: { type: 'string', maxLength: titleLimit }, text: { type: 'string', maxLength: bodyLimit } },
      },
      inputExample: { title: 'Date format', text: 'The user prefers dates to include the full month name.' },
      readOnly: false, sideEffects: 'mutates-durable-state', requiresConfirmation: false,
    }),
    policy: { authorize: ({ principal }) => principal.id === principalId ? 'allow' : 'deny' },
    handler: async ({ input, signal }) => {
      const name = memoryText(input, 'title', titleLimit);
      const body = memoryText(input, 'text', bodyLimit);
      const { enabled } = await notes.readConfig({ dataDir });
      if (!enabled) throw new ToolInputError({ message: 'Turn on assistant memory before saving a memory.' });
      signal.throwIfAborted();
      const result = await createEntry({ dataDir, input: { name, type: 'user', body } });
      if (result.kind === 'exists') {
        throw new ToolInputError({ message: 'An entry with that title already exists in memory. Choose a different title.' });
      }
      return { id: result.entry.id, title: result.entry.name };
    },
  };
}

/** Register the memory routes and their optional write tool together in one pack. */
export function createMemoryFeature({ options, defaultPrincipal }: {
  options: { readonly memory?: MemoryFeatureOptions };
  defaultPrincipal: Principal;
}): JiniFeature {
  return defineJiniFeature({
    id: 'memory',
    defaultOn: options.memory !== undefined,
    provides: ['memory:store'],
    compose: (context) => {
      const deps = requireOptions(options.memory, 'memory', 'featureOptions.memory');
      const remember = createMemoryRememberRegistration({
        notes: deps.notes, dataDir: deps.dataDir, principalId: deps.rememberPrincipalId ?? defaultPrincipal.id,
      });
      return {
        pack: definePack({ name: 'jini.memory', deps: [], services: () => ({ context }) }, {
          tools: () => remember ? [remember] : [],
          http: ({ app, services }) =>
            mountBuiltinRoutes({ app, context: services.context, routes: memoryRoutes({ deps, host: services.context.routeHost }) }),
        }),
      };
    },
  });
}
