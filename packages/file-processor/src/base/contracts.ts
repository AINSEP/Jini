export interface FileReadLimits {
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxLines: number;
  readonly maxRows: number;
  readonly maxPages: number;
  readonly maxSheets: number;
  readonly maxColumns: number;
  readonly maxExpandedBytes: number;
}

export interface FileWriteLimits {
  readonly maxInputBytes?: number;
  readonly maxOutputBytes?: number;
  readonly maxPages?: number;
  readonly maxSlides?: number;
  readonly maxBlocks?: number;
}

export interface FileOperationOptions {
  readonly signal?: AbortSignal | undefined;
}

type Page = { readonly nextCursor?: string };
type TextContent = Page & { readonly kind: 'text'; readonly text: string };
type PageContent = Page & { readonly kind: 'pages'; readonly pages: readonly string[] };
type TableContent = Page & { readonly header: readonly string[]; readonly rows: readonly (readonly string[])[] };

export type ExtractedContent = TextContent | PageContent
  | (TableContent & { readonly kind: 'csv' })
  | { readonly kind: 'workbook'; readonly totalSheets?: number; readonly sheets: readonly (TableContent & { readonly name: string })[] };

export type FileContent = ExtractedContent
  | { readonly kind: 'image'; readonly width?: number; readonly height?: number };

export interface FileExtractor {
  readonly types: readonly string[];
  extract(required: {
    readonly bytes: Uint8Array;
    readonly name: string;
    readonly limits: FileReadLimits;
  }, optional?: FileOperationOptions & { readonly cursor?: number; readonly sheet?: number | undefined }): Promise<ExtractedContent>;
}

export interface WrittenFile {
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export interface FileExporter<TDocument> {
  readonly types: readonly string[];
  write(required: { readonly document: TDocument; readonly limits: FileWriteLimits }, optional?: FileOperationOptions): Promise<WrittenFile>;
}

export interface FileAttachment {
  readonly bytes: Uint8Array;
  readonly name: string;
  /** A display hint only. Binary dispatch is determined by the file's bytes. */
  readonly mime?: string;
}

export interface AttachmentReader {
  /** Bind this port to one authenticated conversation. A foreign id must look absent. */
  resolveAttachment(required: { id: string; maxBytes: number }, optional?: FileOperationOptions):
    FileAttachment | undefined | Promise<FileAttachment | undefined>;
}

type RootSource = { readonly root: string; readonly path: string; readonly attachmentId?: never };
type AttachmentSource = { readonly attachmentId: string; readonly root?: never; readonly path?: never };

export type CsvDelimiter = ',' | ';' | '\t' | '|';
export type FileReadRequest = (RootSource | AttachmentSource) & {
  readonly cursor?: string;
  readonly sheet?: number;
  readonly delimiter?: CsvDelimiter;
};
export type FileReadRefusal = { readonly ok: false; readonly code: FileRefusalCode; readonly message: string };
export type FileReadResult = FileReadRefusal
  | { readonly ok: true; readonly name: string; readonly mime: string; readonly size: number; readonly content: FileContent };

export interface FileReader {
  read(required: FileReadRequest, optional?: FileOperationOptions & { readonly attachments?: AttachmentReader }): Promise<FileReadResult>;
}

export type FileRefusalCode = 'outside_root' | 'unknown_attachment' | 'too_large' | 'unsupported_type' | 'denied';

export class FileProcessingError extends Error {
  readonly code: FileRefusalCode;
  constructor({ code, message, cause }: { code: FileRefusalCode; message: string; cause?: unknown }) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'FileProcessingError';
    this.code = code;
  }
}
