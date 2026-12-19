import type { FileAttachment } from '../base/contracts.js';
import { extractAttachment } from './extract.js';

// Each fork handles one attachment. Exit after flushing IPC even if a parser left handles open.
process.once('message', async (file: FileAttachment) => {
  const reply = await extractAttachment(file);
  process.send!(reply, () => process.exit(0));
});
