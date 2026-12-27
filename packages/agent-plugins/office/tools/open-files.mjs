import { fileFrameTool } from './file-frame.mjs';

export default fileFrameTool(async (frame, _input, signal) => ({ files: await frame.openFiles({ signal }) }));
