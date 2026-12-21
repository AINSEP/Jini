import { z } from 'zod';
import { pdfFileIdPattern } from '../workspace.js';

export const pdfFileId = z.string().regex(new RegExp(`^${pdfFileIdPattern}$`, 'u'),
  'Use the PDF library UUID from pdf.list without a PDF:, LIB:, or library: prefix.');
export const pdfFileInput = z.strictObject({ id: pdfFileId });
export const pdfValues = z.record(z.string().min(1).max(512), z.union([
  z.string().max(32_000), z.boolean(), z.array(z.string().max(4096)).max(100), z.null(),
]));
export const pdfEdits = pdfFileInput.extend({ values: pdfValues.optional() });
