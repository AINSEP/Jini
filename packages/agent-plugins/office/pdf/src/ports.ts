import type { ComponentPropsWithRef, ComponentType, ReactNode } from 'react';
import type { PdfBridge, PdfEdits, PdfFillDraftInput, PdfFillDraftResult, PdfSignatureResponse, PdfSigningBridge,
  PdfViewChanges, PdfViewState, PdfPageObservation, PdfLibraryEntry, PdfViewerPort } from '@jini-ai/office/pdf';

type ContextEntity = { kind: 'pdf' | 'pdf-field'; id: string; page: number; revision: number | null; parentId?: string | undefined; reference?: string | undefined };
type LibraryImport = { imported: number };

export type Translate = (key: string, params?: Record<string, string | number>) => string;
export type LibraryBridge = { onChanged(input: { listener: () => void }): () => void };

type RenderActions = {
  'files.back': [{ fromViewer: boolean }, unknown];
  'pdf.undo_remove_field': [{ id: string; fieldId: string }, unknown];
  'pdf.set_view': [{ id: string } & PdfViewChanges, PdfViewState];
  'pdf.rotate_pages': [{ id: string; pages: number[]; degrees: 90 | 180 | 270 }, unknown];
  'pdf.reorder_pages': [{ id: string; order: number[] }, unknown];
  'pdf.observe_page': [PdfPageObservation, PdfViewState];
  'pdf.start_signing': [{ id: string }, PdfViewState];
  'pdf.signingEdit': [Parameters<PdfSigningBridge['update']>[0], Awaited<ReturnType<PdfSigningBridge['update']>>];
  'pdf.finish_signing': [Parameters<PdfSigningBridge['finish']>[0], unknown];
  'pdf.signingAdopt': [Parameters<PdfSigningBridge['adopt']>[0], unknown];
  'pdf.signingRespond': [PdfSignatureResponse, { saved: boolean }];
  'pdf.export': [PdfEdits, Awaited<ReturnType<PdfBridge['save']>>];
  'pdf.fill': [PdfFillDraftInput, PdfFillDraftResult];
};
type Tabs = { id: string; label: string; icon?: ReactNode | undefined; tag?: string | undefined; handle?: string | undefined };
type Close = { onClose: () => void };
type ButtonProps = Omit<ComponentPropsWithRef<'button'>, 'type' | 'title' | 'aria-label'> & { label: string; icon: string };

export interface DocumentsUi {
  guardClose?(guard: { unsaved(): boolean; version(): unknown; save(): Promise<unknown> }): () => void;
  /** `false` gives hosts without signing a viewer that still fills forms. */
  signingAvailable?: boolean | undefined;
  ViewerSheet: ComponentType<{
    overlay?: boolean | undefined;
    open: boolean; height: number; active: string; tabs: readonly { id: string; label: string }[];
    onClose(): void; onOpen(): void; onResize(height: number): void; onSelect(id: string): void;
    summary?: ReactNode | undefined; content?: ReactNode | undefined; children: ReactNode;
  }>;
  bindPdfViewer(input: { bridge: PdfBridge }): PdfViewerPort<HTMLCanvasElement>;
  readPdfView(id: string): Promise<PdfViewState>;
  pickPdfs(bridge: PdfBridge): Promise<PdfLibraryEntry[]>;
  renamePdf(input: { id: string; name: string }): Promise<PdfLibraryEntry>;
  sharePdf(input: { id: string; shared: boolean }): Promise<void>;
  trashLibraryFile(id: string): Promise<unknown>;
  exportLibraryFile(id: string): Promise<boolean>;
  invoke<Key extends keyof RenderActions>(key: Key, input: RenderActions[Key][0]): Promise<RenderActions[Key][1]>;
  useT(): Translate;
  useFormats(): { t: Translate; locale: string; number(value: number, options?: Intl.NumberFormatOptions): string;
    date(value: Date | number, options?: Intl.DateTimeFormatOptions): string; list(values: readonly string[]): string };
  usePageHash(): string;
  openPdfRoute?(id?: string): void;
  useLibraryAction(): { run(input: { work: () => Promise<string | void> }): Promise<void>; status: string; error: string; busy: boolean };
  diagnostic(message: string, t: Translate, number?: (value: number) => string): string;
  pageEntity(entity: ContextEntity, selected?: boolean): Record<string, string | undefined>;
  pageTab(tab: string): Record<string, string>;
  selectAssistantObject(object: { kind: 'pdf'; id: string; title: string; page: number; fieldId?: string | undefined }): void;
  clearAssistantObject(id: string, kind: 'pdf'): void;
  composeForAssistant(text: string): void;
  importMessage(result: LibraryImport, t: Translate, locale: string): string;
  formatSize(input: { size: number }, locale: string): string;
  libraryError(input: { error: unknown }): string;
  maxPdfBytes?: number;
  dropLibraryFiles(library: LibraryBridge, files: File[]): Promise<LibraryImport>;
  signatureInitialsFont: string;
  signatureInk: string;
  signatureFontStacks: Record<'Great Vibes' | 'Allura' | 'Sacramento', string>;
  IconButton: ComponentType<ButtonProps>;
  Glyph: ComponentType<{ name: string; size?: number | undefined; className?: string | undefined }>;
  DialogX: ComponentType<Close & { disabled?: boolean | undefined; label?: string | undefined }>;
  FileDropHint: ComponentType<{ label: string; over?: boolean | undefined; busy?: boolean | undefined }>;
  RecordBacklinks: ComponentType<{ kind: 'pdf'; id: string }>;
  PageHeading: ComponentType<{ kicker?: string | undefined; title: string; description?: string | undefined; actions?: ReactNode | undefined }>;
  EmptyState: ComponentType<{ title: string; hint?: string | undefined; action?: ReactNode | undefined }>;
  PageDialog: ComponentType<{ title: string; close: () => void; children: ReactNode }>;
  TabBar: ComponentType<{ tabs: readonly Tabs[]; active: string; select(id: string): void; group: string; label: string }>;
  TabPanel: ComponentType<{ group: string; active: string; children: ReactNode }>;
}
