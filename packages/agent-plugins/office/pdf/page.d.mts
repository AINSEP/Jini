import type { ComponentType } from 'react';

/** The host supplies these types, so this file type-checks without another Jini package.
 * With `@jini-ai/office` installed, `bridge` is `PdfBridge`, `viewState` is `PdfViewState` and
 * `fileSheet` is `ViewerFileSheet<ReactNode>` from `@jini-ai/office/pdf`; `ui` is the page's `DocumentsUi`. */
export type PdfPageTypes = { bridge: object; ui: object; viewState: object; fileSheet: object };

export type PdfTransport = {
  invoke<Output>(id: string, input: unknown): Promise<Output>;
  onChanged(listener: () => void): () => void;
  onViewChanged(listener: () => void): () => void;
};

export type LibraryBridge = { onChanged(input: { listener: () => void }): () => void };

/** Pass `pdf`, or a `transport` to build it from. Without one, `library` or `ui`, the page says it is unavailable. */
export type PdfPageOptions<Types extends PdfPageTypes = PdfPageTypes> = {
  pdf?: Types['bridge'] | undefined;
  transport?: PdfTransport | undefined;
  library?: LibraryBridge | undefined;
  ui?: Types['ui'] | undefined;
};

export type PdfShellMount = {
  root: HTMLElement;
  route: { view: 'list' | 'viewer' | 'signing'; params?: { id?: string; ref?: string } };
  guardClose?(guard: { unsaved(): boolean; version(): unknown; save(): Promise<unknown> }): () => void;
  open(piece: 'pdf', view: 'list' | 'viewer', params?: { id: string }): Promise<unknown>;
};

export type PdfFileProps<Types extends PdfPageTypes = PdfPageTypes> = {
  ui: Types['ui'];
  id: string;
  bridge: Types['bridge'];
  signRoute: boolean;
  title?: string | undefined;
  onView?: ((view: Types['viewState']) => void) | undefined;
  fileSheet?: Types['fileSheet'] | undefined;
};

export type PdfFileMountOptions<Types extends PdfPageTypes = PdfPageTypes> = {
  root: HTMLElement;
  id: string;
  title?: string | undefined;
  signRoute?: boolean | undefined;
  pdf?: Types['bridge'] | undefined;
  transport?: PdfTransport | undefined;
  ui?: Types['ui'] | undefined;
};

export declare function loadPdfPage<Types extends PdfPageTypes = PdfPageTypes>(options: PdfPageOptions<Types>): Promise<{
  mount(input: PdfShellMount): () => void;
}>;

export declare function loadPdfFile<Types extends PdfPageTypes = PdfPageTypes>(): Promise<{
  PdfFile: ComponentType<PdfFileProps<Types>>;
  mountPdfFile(options: PdfFileMountOptions<Types>): { destroy(): void };
  createPdfBridge(transport: PdfTransport): Types['bridge'];
}>;

declare const descriptor: Readonly<{
  piece: 'pdf';
  title: string;
  views: readonly ('list' | 'viewer' | 'signing')[];
}>;
export default descriptor;
