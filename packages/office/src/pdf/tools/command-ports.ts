import type { PdfViewState } from '../workspace.js';
import type { PdfLibrary } from '../core/pdf-library.js';
import type { PdfSigningService } from '../core/pdf-signing-service.js';
import type { CommandCaller, DesktopRegistry } from './command.js';

export type RequirePdf = (id: string, caller: CommandCaller) => void;

export type PdfSigningCommands = {
  registry: DesktopRegistry; signing: PdfSigningService; library: PdfLibrary; requireAccess: RequirePdf;
};

export type PdfViews = {
  read(id: string): PdfViewState;
  update(id: string, changes: Partial<PdfViewState>): PdfViewState;
};
