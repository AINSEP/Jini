// One projected tool per sheet command. The workspace port receives the original command id.
const failed = (code, message) => ({ error: { code, message } });

function spreadsheetFailure(error) {
  const fallback = 'The spreadsheet command failed.';
  // A dependency can attach a code to an error. Only Office's domain errors carry public copy.
  if (error?.name !== 'OfficeError' || typeof error.code !== 'string' || typeof error.message !== 'string') {
    return failed('OFFICE_SHEET_COMMAND_FAILED', fallback);
  }
  // Office preserves the underlying message on these failures for diagnostics.
  if (error.code === 'io-failed' || error.code === 'transaction-failed') return failed(error.code, fallback);
  return failed(error.code, error.message);
}

export function spreadsheetTool(id) {
  function withWorkspace({ spreadsheets } = {}) {
    return {
      // Shown on the approval card before a write or delete runs.
      async describeAffectedResources(context) {
        return await spreadsheets?.describeAffectedResources?.({ ...context, id }) ?? ['Office spreadsheets'];
      },
      async invoke(context) {
        const { signal } = context;
        if (signal?.aborted) return failed('ABORTED', 'The spreadsheet request was cancelled.');
        if (!spreadsheets) {
          return failed('OFFICE_SHEETS_UNAVAILABLE', 'The host has not connected Office spreadsheets. Enable spreadsheet editing in this app and retry.');
        }
        try {
          return await spreadsheets.invoke({ ...context, id });
        } catch (error) {
          return spreadsheetFailure(error);
        }
      },
    };
  }
  return { ...withWorkspace(), withWorkspace };
}

/** Binds the tools from `buildSpreadsheetTools` (`@jini-ai/office/spreadsheets/tools`) as one workspace port. */
export function bindSpreadsheetTools(tools) {
  const byId = new Map(tools.map(tool => [tool.id, tool]));
  const find = id => {
    const tool = byId.get(id);
    // A missing host command is an actionable Office refusal from this adapter.
    if (!tool) throw Object.assign(new Error(`This host does not offer ${id}.`), { name: 'OfficeError', code: 'missing-capability' });
    return tool;
  };
  return {
    async describeAffectedResources({ id, input }) {
      const approval = await find(id).summarizeApproval?.({ input });
      if (approval) return [approval.summary, ...approval.facts.map(fact => `${fact.label}: ${fact.value}`)];
      const target = input?.officeId ?? input?.id;
      return [`Office spreadsheet ${target ?? 'open in the editor'}`];
    },
    invoke({ id, input, signal = new AbortController().signal, run }) {
      return find(id).execute(input, { runId: run?.id ?? 'office-plugin', signal });
    },
  };
}
