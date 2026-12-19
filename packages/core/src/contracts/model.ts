import type { JsonValue } from '../primitives/json.js';

/** Shared fields must suffice for rendering. Only the writing adapter may read its own
 * JSON namespace (for example native.tiptap). Preserve other namespaces opaquely.
 * Capability flags describe a provider entry and never belong in saved data. */
export interface DomainModel {
  readonly schemaVersion: number;
  readonly native?: Readonly<Record<string, JsonValue>>;
}

export interface DocMark {
  readonly type: string;
  readonly attrs?: Readonly<Record<string, JsonValue>>;
}

/** Shared rich text uses the ProseMirror JSON shape without editor dependencies. */
export interface DocNode {
  readonly type: string;
  readonly attrs?: Readonly<Record<string, JsonValue>>;
  readonly content?: readonly DocNode[];
  readonly marks?: readonly DocMark[];
  readonly text?: string;
}

export interface Doc extends DomainModel {
  readonly schemaVersion: 1;
  readonly type: 'doc';
  readonly content: readonly DocNode[];
}

/** Successful export payload inside ProviderResult. Show dropped features in the
 * result card. A lossless export explicitly returns an empty list. */
export interface ExportResult<Output> {
  readonly output: Output;
  readonly dropped: readonly string[];
}
