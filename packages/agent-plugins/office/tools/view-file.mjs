import { fileFrameTool } from './file-frame.mjs';

const pieces = new Set(['docs', 'spreadsheets', 'slides', 'pdf', 'notes']);

export default fileFrameTool(async (frame, { piece, ref }, signal) => {
  // Direct tool callers can bypass the contribution schema validator.
  if (!pieces.has(piece) || typeof ref !== 'string' || !ref.trim() || ref.length > 240) {
    return { error: { code: 'INVALID_INPUT', message: 'Choose a file type and a valid file reference.' } };
  }
  const opened = await frame.view({ piece, ref, signal });
  return opened ? { opened: true } : { error: { code: 'NOT_FOUND', message: 'The requested file could not be opened.' } };
}, ({ input }) => [`Show file ${JSON.stringify(input.ref)} in the workspace view`]);
