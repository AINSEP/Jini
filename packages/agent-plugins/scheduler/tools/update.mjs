import { describeExistingSchedule, schedulerTool } from '../lib/tool.mjs';

export default schedulerTool(({ scheduler, input, signal }) => scheduler.update(input, { signal }), describeExistingSchedule);
