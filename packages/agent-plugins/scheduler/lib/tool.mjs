export function refusal(code, message) {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}

export function schedulerTool(run, describeAffectedResources) {
  function withWorkspace(workspace) {
    return {
      ...(describeAffectedResources ? {
        describeAffectedResources: args => describeAffectedResources(args, workspace),
      } : {}),
      async invoke({ input, signal, capabilities }) {
        try {
          signal?.throwIfAborted();
          const context = workspace ?? capabilities?.scheduler;
          if (!context?.scheduler) throw refusal('SCHEDULER_UNAVAILABLE', 'this workspace has no scheduler');
          const timeZone = context.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
          return await run({ ...context, timeZone, input, signal });
        } catch (error) {
          // Phase 2 exposes its actionable error through ClientFacingError.
          if (signal?.aborted) return { error: 'ABORTED', message: 'The scheduler request was canceled.' };
          const code = error.apiError?.details?.reason ?? error.apiError?.code ?? error.code;
          return typeof code === 'string'
            ? { error: code, message: error.apiError?.message ?? error.message }
            : { error: 'SCHEDULER_FAILED', message: 'The scheduler could not complete this request.' };
        }
      },
    };
  }
  return { ...withWorkspace(), withWorkspace };
}
