function failed(code, message) {
  return { error: { code, message } };
}

export function linkedNoteTool(piece, id) {
  function withWorkspace(workspace = {}) {
    return {
      async invoke(context) {
        const port = workspace[piece];
        // Workspace bindings are optional when the plugin is installed without a notes host.
        if (!port) return failed('missing-capability', `The host has not connected Office ${piece}.`);
        try {
          context.signal?.throwIfAborted();
          return await port.invoke({ ...context, id });
        } catch (error) {
          if (context.signal?.aborted) return failed('cancelled', 'The Office command was cancelled.');
          if (typeof error?.code === 'string') return failed(error.code, error.message);
          return failed('io-failed', 'Could not complete the Office note command.');
        }
      },
    };
  }
  return { ...withWorkspace(), withWorkspace };
}

async function trash({ input, id, requestDelete, remove, get, context }) {
  const note = await get(input.id);
  const revision = input.revision ?? note.revision;
  // Recheck before showing a delete card and pass the same revision into the mutation.
  if (revision !== note.revision) return failed('stale-revision', 'This note changed. Read it again before requesting deletion.');
  if (!requestDelete) return failed('missing-capability', 'The host has not connected the Office delete action.');
  return requestDelete({ ...context, id, revision, title: note.title, apply: async () => {
    await remove({ id: input.id, revision });
    return null;
  } });
}

export function bindNoteTools({ notes, isSticky, linkOptions, requestDelete }) {
  async function get(input) {
    const note = await notes.get(input);
    const sticky = await isSticky?.(input.id);
    return { ...note, ...(sticky && { sticky: true }), truncated: false };
  }
  const handlers = {
    'note.list': notes.find,
    'note.get': get,
    'note.links': linkOptions,
    'note.backlinks': notes.backlinks,
    'note.create': input => notes.create({ ...input, tags: input.tags ?? [], links: input.links ?? [] }),
    'note.update': notes.update,
    'note.append': async input => {
      const { id, revision } = await notes.append(input);
      return { id, revision };
    },
    'note.search': input => input.id ? get(input) : notes.find({ query: input.query ?? '' }),
    'note.rename': async ({ id, title, revision }) => {
      const { body, tags, links } = await notes.get({ id });
      const saved = await notes.update({ id, title, revision, body, tags, links });
      return { id, title: saved.title, revision: saved.revision };
    },
    'note.remove': (input, context) => trash({
      input, id: context.id, requestDelete, remove: notes.remove, get: id => notes.get({ id }), context,
    }),
  };
  return { invoke: context => invoke(handlers, context) };
}

function invoke(handlers, context) {
  const handler = handlers[context.id];
  if (!handler) return failed('missing-capability', `The host has not connected ${context.id}.`);
  return handler(context.input, context);
}

export function bindStickyTools({ stickies, requestDelete, remove }) {
  const handlers = {
    'stickies.list': async ({ query, id, offset = 0 }) => {
      const all = id ? [await stickies.get(id)] : await stickies.list(query);
      return { items: all.slice(offset), total: all.length, desktopAvailable: stickies.desktopAvailable };
    },
    'stickies.create': ({ text = '', color = 'yellow' }) => stickies.create({ text, color }),
    'stickies.update': stickies.update,
    'stickies.move': stickies.move,
    'stickies.pin': input => stickies.pin({ ...input, pinned: true }),
    'stickies.unpin': input => stickies.pin({ ...input, pinned: false }),
    'stickies.delete': (input, context) => trash({
      input, id: context.id, requestDelete, remove, get: stickies.get, context,
    }),
    'stickies.to_todo': (input, context) => stickies.toTodo(input, { actor: context.actor ?? 'agent' }),
  };
  return { invoke: context => invoke(handlers, context) };
}
