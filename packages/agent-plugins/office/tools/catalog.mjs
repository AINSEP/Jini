function failure(code, message) {
  return { error: { code, message } };
}

const cancelled = () => failure('ABORTED', 'The Office catalog request was cancelled.');

function catalogFailure(error) {
  // Office adapters expose domain errors. Legacy or host I/O errors can carry private paths.
  if (error?.name === 'OfficeError' && typeof error.code === 'string' && typeof error.message === 'string') {
    return failure(error.code, error.message);
  }
  return failure('OFFICE_CATALOG_READ_FAILED', 'Could not read files from the Office catalog.');
}

// A loaded tool can serve multiple workspaces. Bind the catalog on the projected
// module so an invocation always uses the store selected by its authenticated host.
export function catalogTool(piece) {
  function withWorkspace({ catalog } = {}) {
    return {
      async invoke({ input, signal }) {
        if (signal?.aborted) return cancelled();
        if (!catalog) return failure('OFFICE_CATALOG_UNAVAILABLE', 'The host has not connected an Office catalog.');
        try {
          const result = await catalog.list({ piece, search: input.search ?? input.query, trash: input.trash, signal });
          signal?.throwIfAborted();
          return result;
        } catch (error) {
          if (signal?.aborted) return cancelled();
          return catalogFailure(error);
        }
      },
    };
  }
  return { ...withWorkspace(), withWorkspace };
}
