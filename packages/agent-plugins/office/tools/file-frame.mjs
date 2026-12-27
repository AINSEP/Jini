const failure = (code, message) => ({ error: { code, message } });

export function fileFrameTool(action, describeAffectedResources) {
  function withWorkspace({ fileFrame } = {}) {
    return {
      ...(describeAffectedResources ? { describeAffectedResources } : {}),
      async invoke({ input, signal }) {
        if (signal?.aborted) return failure('ABORTED', 'The file tab request was cancelled.');
        // Some hosts serve the file catalog without exposing a connected Office view.
        if (!fileFrame) return failure('OFFICE_VIEW_UNAVAILABLE', 'No Office file view is connected.');
        try {
          return await action(fileFrame, input, signal);
        } catch {
          // Host errors can contain details about UI sessions and local files.
          if (signal?.aborted) return failure('ABORTED', 'The file tab request was cancelled.');
          return failure('OFFICE_VIEW_FAILED', 'The Office file view did not accept the request.');
        }
      },
    };
  }
  return { ...withWorkspace(), withWorkspace };
}
