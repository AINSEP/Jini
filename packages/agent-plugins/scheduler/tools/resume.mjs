import { schedulerTool } from '../lib/tool.mjs';

export default schedulerTool(({ scheduler, input, signal }) => scheduler.resume(input, { signal }), ({ input }) => [`Schedule: ${input.id}`]);
