import type { ComponentType, ReactNode } from 'react';
import type { PdfBridge, PdfViewState, ViewerFileSheet } from '@jini-ai/office/pdf';
import type { PdfTransport } from './src/bridge.js';
import type { DocumentsUi, LibraryBridge } from './src/ports.js';

export type { DocumentsUi, LibraryBridge, PdfTransport };

/** Pass `pdf`, or a `transport` to build it from. Without one, `library` or `ui`, the page says it is unavailable. */
export type PdfPageOptions = {
  pdf?: PdfBridge | undefined;
  transport?: PdfTransport | undefined;
  library?: LibraryBridge | undefined;
  ui?: DocumentsUi | undefined;
};

export type PdfShellMount = {
  root: HTMLElement;
  route: { view: 'list' | 'viewer' | 'signing'; params?: { id?: string; ref?: string } };
  open(piece: 'pdf', view: 'list' | 'viewer', params?: { id: string }): Promise<unknown>;
};

export type PdfFileProps = {
  ui: DocumentsUi;
  id: string;
  bridge: PdfBridge;
  signRoute: boolean;
  title?: string | undefined;
  onView?: ((view: PdfViewState) => void) | undefined;
  fileSheet?: ViewerFileSheet<ReactNode> | undefined;
};

export type PdfFileMountOptions = {
  root: HTMLElement;
  id: string;
  title?: string | undefined;
  signRoute?: boolean | undefined;
  pdf?: PdfBridge | undefined;
  transport?: PdfTransport | undefined;
  ui?: DocumentsUi | undefined;
};

export declare function loadPdfPage(options: PdfPageOptions): Promise<{
  mount(input: PdfShellMount): () => void;
}>;

export declare function loadPdfFile(): Promise<{
  PdfFile: ComponentType<PdfFileProps>;
  mountPdfFile(options: PdfFileMountOptions): { destroy(): void };
  createPdfBridge(transport: PdfTransport): PdfBridge;
}>;

declare const descriptor: Readonly<{
  piece: 'pdf';
  title: string;
  views: readonly ('list' | 'viewer' | 'signing')[];
}>;
export default descriptor;
