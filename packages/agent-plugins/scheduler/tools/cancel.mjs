import { describeExistingSchedule, refusal, schedulerTool } from '../lib/tool.mjs';

export default schedulerTool(({ scheduler, input, signal }) => {
  // The port deletes the schedule when no run is named; deleting has its own tool and approval.
  if (!input.runId) throw refusal('ROUTINE_RUN_ID_REQUIRED', 'give runId; use scheduler_delete to remove a schedule');
  return scheduler.cancel(input, { signal });
}, describeExistingSchedule);
