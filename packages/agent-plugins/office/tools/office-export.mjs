import { linkedNoteTool } from './linked-notes.mjs';

export default linkedNoteTool('savedExport', 'office.export', 'export');

export function bindOfficeExportTool(action, callerFor) {
  return {
    async invoke(context) {
      const caller = await callerFor(context);
      return action.apply(action.input.parse(context.input), { ...caller, signal: context.signal });
    },
  };
}
