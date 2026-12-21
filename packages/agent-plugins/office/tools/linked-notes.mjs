function failed(code, message) {
  return { error: { code, message } };
}

export function linkedNoteTool(piece, id, label = piece) {
  function withWorkspace(workspace = {}) {
    return {
      async describeAffectedResources(context) {
        return await workspace[piece]?.describeAffectedResources?.({ ...context, id }) ?? [`Office ${label}`];
      },
      async invoke(context) {
        const port = workspace[piece];
        // Workspace bindings are optional when the plugin is installed without a notes host.
        if (!port) return failed('missing-capability', `The host has not connected Office ${label}.`);
        try {
          context.signal?.throwIfAborted();
          return await port.invoke({ ...context, id });
        } catch (error) {
          if (context.signal?.aborted) return failed('cancelled', 'The Office command was cancelled.');
          if (typeof error?.code === 'string') return failed(error.code, error.message);
          return failed('io-failed', `Could not complete the Office ${label} command.`);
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
  if (!requestDelete || !remove) return failed('missing-capability', 'The host has not connected the Office delete action.');
  return requestDelete({ ...context, id, revision, title: note.title, apply: async () => {
    // The approval can outlive the reviewed revision. The host removal also checks the expected revision atomically.
    if ((await get(input.id)).revision !== revision) {
      throw Object.assign(new Error('This note changed after deletion was requested.'), { code: 'stale-revision' });
    }
    await remove({ id: input.id, revision });
    return null;
  } });
}

export function bindNoteTools({ notes, isSticky, linkOptions, requestDelete, recordInverse, moveToTrash }) {
  async function get(input, context) {
    const note = await notes.get(input);
    // The renderer uses the full stored note shape. Agent reads include projection metadata.
    if (context?.actor === 'user') return note;
    const sticky = await isSticky?.(input.id);
    return { ...note, ...(sticky && { sticky: true }), truncated: false };
  }
  const restored = new Map();
  async function reversible(input, context, apply) {
    const before = await notes.get(input);
    const saved = await apply(input);
    recordInverse?.(context, async () => {
      const alias = restored.get(saved.id);
      const expected = alias?.from === saved.revision ? alias.to : saved.revision;
      await notes.restore({ note: before, expected });
      restored.set(saved.id, { from: before.revision, to: expected + 1 });
    });
    return saved;
  }
  const handlers = {
    'note.list': notes.find,
    'note.get': get,
    'note.links': linkOptions,
    'note.backlinks': notes.backlinks,
    'note.create': async (input, context) => {
      const saved = await notes.create({ ...input, tags: input.tags ?? [], links: input.links ?? [] });
      // Creation undo uses the same host trash operation, including any later revision aliases.
      if (moveToTrash) recordInverse?.(context, () => {
        const alias = restored.get(saved.id);
        const revision = alias?.from === saved.revision ? alias.to : saved.revision;
        return moveToTrash({ id: saved.id, revision });
      });
      return saved;
    },
    'note.update': (input, context) => reversible(input, context, notes.update),
    'note.append': async (input, context) => {
      const { id, revision } = await reversible(input, context, notes.append);
      return { id, revision };
    },
    'note.search': input => input.id ? get(input) : notes.find({ query: input.query ?? '' }),
    'note.rename': async ({ id, title, revision }) => {
      const { body, tags, links } = await notes.get({ id });
      const saved = await notes.update({ id, title, revision, body, tags, links });
      return { id, title: saved.title, revision: saved.revision };
    },
    'note.remove': (input, context) => trash({
      input, id: context.id, requestDelete, remove: moveToTrash, get: id => notes.get({ id }), context,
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
