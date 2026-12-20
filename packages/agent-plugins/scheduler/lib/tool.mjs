export function refusal(code, message) {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}

function errorCode(apiError) {
  return apiError?.details?.reason ?? apiError?.code;
}

function asErrorResult(error, signal) {
  if (signal?.aborted) return { error: 'ABORTED', message: 'The scheduler request was canceled.' };
  // Phase 2 exposes its actionable error through ClientFacingError.
  const apiError = error?.apiError;
  const code = errorCode(apiError) ?? error?.code;
  if (typeof code === 'string') return { error: code, message: apiError?.message ?? error.message };
  return { error: 'SCHEDULER_FAILED', message: 'The scheduler could not complete this request.' };
}

function getWorkspace(workspace, capabilities) {
  const context = workspace ?? capabilities?.scheduler;
  if (!context?.scheduler) throw refusal('SCHEDULER_UNAVAILABLE', 'this workspace has no scheduler');
  const timeZone = context.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return { ...context, timeZone };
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
          return await run({ ...getWorkspace(workspace, capabilities), input, signal });
        } catch (error) {
          return asErrorResult(error, signal);
        }
      },
    };
  }
  return { ...withWorkspace(), withWorkspace };
}

export function describeSchedule(name, schedule, timeZone) {
  if (!schedule) return name;
  const zone = timeZone ?? schedule.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (schedule.kind === 'once') {
    const at = new Intl.DateTimeFormat('en', { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(schedule.at);
    return `${name}, ${at} ${zone}`;
  }
  if (schedule.kind === 'hourly') return `${name}, hourly at :${String(schedule.minute).padStart(2, '0')} ${zone}`;
  return `${name}, ${schedule.kind} ${schedule.time ?? schedule.expression} ${zone}`;
}

export async function describeExistingSchedule({ input }, workspace) {
  const row = await workspace?.scheduler?.get?.({ id: input.id });
  const { name = `Schedule ${input.id}`, schedule } = { ...row, ...input.patch };
  return [describeSchedule(name, schedule, workspace?.timeZone)];
}
