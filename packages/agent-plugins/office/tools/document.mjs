// The plugin loader uses snake-case names. The workspace port receives the original command IDs.
export function documentTool(id) {
  function withWorkspace({ documents } = {}) {
    return {
      async describeAffectedResources(context) {
        // Resolve the affected document in the authenticated workspace when the host supplies a resolver.
        return await documents?.describeAffectedResources?.({ ...context, id }) ?? ['Office documents'];
      },
      async invoke(context) {
        const { signal } = context;
        if (signal?.aborted) return { error: { code: 'ABORTED', message: 'The document request was cancelled.' } };
        if (!documents) return { error: { code: 'OFFICE_DOCS_UNAVAILABLE', message: 'The host has not connected Office documents.' } };
        try {
          return await documents.invoke({ ...context, id });
        } catch (error) {
          // Preserve host domain errors without disclosing uncoded I/O details.
          if (typeof error?.code === 'string' && typeof error.message === 'string') {
            return { error: { code: error.code, message: error.message } };
          }
          return { error: { code: 'OFFICE_DOC_COMMAND_FAILED', message: 'The Office document command failed.' } };
        }
      },
    };
  }
  return { ...withWorkspace(), withWorkspace };
}

/** Bind the reusable Office DocPort commands and host catalog commands to a workspace. */
export function bindDocumentTools({ commands, catalog }) {
  const editIds = new Set(['doc.insert', 'doc.replace_section', 'doc.rewrite_selection', 'doc.replace_text', 'doc.format', 'doc.page',
    'doc.insert_element', 'doc.remove_element', 'doc.edit_table', 'doc.move_section']);
  const handlers = {
    'doc.read': commands.read,
    'doc.undo': commands.undo,
    'doc.save': commands.save,
    'doc.export': commands.export,
    ...(commands.insertImage && { 'doc.insert_image': commands.insertImage }),
  };

  return {
    // The approval card for a removal names what will go.
    async describeAffectedResources(context) {
      const resources = await catalog.describeAffectedResources?.(context) ?? ['Office documents'];
      return context.id === 'doc.remove_element' ? [...removalFacts(context.input), ...resources] : resources;
    },
    invoke(context) {
      const { id, input, signal = new AbortController().signal } = context;
      const handler = handlers[id];
      if (handler) return handler(input, signal);
      if (editIds.has(id)) return commands.edit(id, input, signal);
      // One legacy wire command covers both delete and restore. Only deleting calls the host approval action.
      if (id === 'doc.trash' && input.trashed) return requestDelete(catalog, context);
      return catalog.invoke(context);
    },
  };
}

function removalFacts({ element, index, table, count, revision }) {
  const what = element.replaceAll('_', ' ');
  return [`Remove: ${what}`, ...(table === undefined ? [] : [`Table: ${table}`]), `Number: ${index ?? 1}`,
    ...(count === undefined ? [] : [`How many: ${count}`]), `Revision: ${revision}`];
}

function requestDelete(catalog, context) {
  if (catalog.requestDelete) return catalog.requestDelete(context);
  return { error: { code: 'missing-capability', message: 'The host has not connected the Office delete action.' } };
}
