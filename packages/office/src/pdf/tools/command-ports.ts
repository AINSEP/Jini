import type { PdfViewState } from '../workspace.js';
import type { PdfToolLibrary } from '../core/pdf-library.js';
import type { AsyncPdfSigningService, PdfSigningService } from '../core/pdf-signing-service.js';
import type { CommandCaller, DesktopRegistry } from './command.js';

/** Refuses by throwing or rejecting. Always await it. */
export type RequirePdf = (id: string, caller: CommandCaller) => void | Promise<void>;

export type PdfSigningCommands = {
  registry: DesktopRegistry; signing: PdfSigningService | AsyncPdfSigningService; library: PdfToolLibrary; requireAccess: RequirePdf;
};

export type PdfViews = {
  read(id: string): PdfViewState;
  update(id: string, changes: Partial<PdfViewState>): PdfViewState;
};
