import { describeExistingSchedule, schedulerTool } from '../lib/tool.mjs';

export default schedulerTool(({ scheduler, input, signal }) => scheduler.pause(input, { signal }), describeExistingSchedule);
