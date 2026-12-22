import { describeExistingSchedule, schedulerTool } from '../lib/tool.mjs';

export default schedulerTool(({ scheduler, input: { id, expectedRevision }, signal }) =>
  scheduler.cancel({ id, ...(expectedRevision === undefined ? {} : { expectedRevision }) }, { signal }), describeExistingSchedule);
