import { FileProcessingError } from '../base/contracts.js';

export class PdfEditError extends FileProcessingError {
  readonly reason: 'encrypted' | 'signed' | 'malformed' | 'xfa' | 'unsupported-glyph';

  constructor(reason: PdfEditError['reason'], message: string, cause?: unknown) {
    super({ code: 'denied', message, cause });
    this.reason = reason;
  }
}
