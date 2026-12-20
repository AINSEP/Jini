import { describeExistingSchedule, schedulerTool } from '../lib/tool.mjs';

export default schedulerTool(({ scheduler, input, signal }) => scheduler.resume(input, { signal }), describeExistingSchedule);
