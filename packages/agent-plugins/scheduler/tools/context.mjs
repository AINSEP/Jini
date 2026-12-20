import { schedulerTool } from '../lib/tool.mjs';

export default schedulerTool(async ({ scheduler, timeZone, now }) => ({
  now: new Date(now?.() ?? Date.now()).toISOString(),
  timeZone,
  handlers: await scheduler.handlers(),
}));
