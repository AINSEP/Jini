import type { A2uiIdsPort, A2uiInterpreter } from '@jini-ai/protocol/a2ui';
import type { ReactNode } from 'react';
import type { JsonSchema, SchemaBinding, SchemaBindingDetails, SchemaDataOption, SchemaPath } from '../settings-form/index.js';
import type { CanvasCatalog, CanvasDocument, CanvasEdit, CanvasJsonObject, CanvasNode } from './core/index.js';

export interface CanvasPageRevision {
  readonly revision: string;
  readonly document: CanvasDocument;
}

export type CanvasSaveResult =
  | { readonly status: 'saved'; readonly page: CanvasPageRevision }
  | { readonly status: 'stale'; readonly current: CanvasPageRevision };

export interface CanvasPageStorePort {
  readonly load: (input: { readonly pageId: string; readonly signal: AbortSignal }) => Promise<CanvasPageRevision>;
  /** Atomically compare expectedRevision and write. Stale attempts must not write anything. */
  readonly save: (input: {
    readonly pageId: string; readonly expectedRevision: string; readonly document: CanvasDocument;
  }) => Promise<CanvasSaveResult>;
}

export interface CanvasRenderProps {
  readonly interpreter: A2uiInterpreter;
  readonly surfaceId: string;
  readonly interactive: boolean;
  readonly onAction: (componentId: string) => void;
  readonly decorate?: (componentId: string, content: ReactNode) => ReactNode;
}

export interface CanvasActionRequest {
  readonly pageId: string;
  readonly nodeId: string;
  /** Opaque host ID. A discovered component or declared action is never authorization. */
  readonly actionId: string;
  readonly context: Readonly<Record<string, unknown>>;
}

export interface CanvasViewPorts {
  readonly catalog: CanvasCatalog;
  readonly clock: { nowMs(): number };
  readonly ids: A2uiIdsPort;
  /** Bind the shared A2uiSurfaceRenderer and the host's admitted renderer registry. */
  readonly render: (props: CanvasRenderProps) => ReactNode;
  /** Read already-resolved data. Fetching, subscriptions and refresh policy stay with the host. */
  readonly resolveData?: (input: { readonly pageId: string; readonly document: CanvasDocument }) => CanvasJsonObject | undefined;
  readonly dispatchAction?: (input: CanvasActionRequest) => void;
  readonly decorate?: (input: { readonly node: CanvasNode; readonly content: ReactNode }) => ReactNode;
}

export interface CanvasPaletteItem {
  readonly component: string;
  readonly label: string;
  readonly create: (input: { readonly id: string; readonly newNodeId: () => string }) => Omit<Extract<CanvasEdit, { kind: 'insert' }>, 'kind' | 'parentId'>;
}

export interface CanvasSettingsProps {
  readonly document: CanvasDocument;
  readonly node: CanvasNode;
  readonly apply: (edit: CanvasEdit) => boolean;
  readonly close: () => void;
}

/** Data a property of this node can bind to. Running anything to get samples is the host's job. */
export type CanvasDataOptions = (input: {
  readonly document: CanvasDocument; readonly node: CanvasNode; readonly path: SchemaPath; readonly schema: JsonSchema;
}) => readonly SchemaDataOption[] | Promise<readonly SchemaDataOption[]>;

/** A more specific schema for a property only the host understands, or nothing. */
export type CanvasSchemaFor = (input: {
  readonly node: CanvasNode; readonly path: SchemaPath; readonly schema: JsonSchema; readonly value: unknown;
}) => JsonSchema | undefined;

interface CanvasBindingAt {
  readonly document: CanvasDocument; readonly node: CanvasNode; readonly path: SchemaPath; readonly binding: SchemaBinding;
}

/** Where a host keeps a binding's refresh, selector and arguments. The page itself stores only `{ path }`. */
export interface CanvasBindingDetailsPort {
  readonly read: (input: CanvasBindingAt) => SchemaBindingDetails | undefined;
  /** Called after the settings are applied, once per binding the person changed. */
  readonly write: (input: CanvasBindingAt & { readonly details: SchemaBindingDetails }) => void;
  /** An object schema for this binding's details. Omit for plain refresh, selector and arguments. */
  readonly schema?: (input: CanvasBindingAt) => JsonSchema | undefined;
}

export interface CanvasIncomingRevisionPort {
  /** Return a stable snapshot until the page's published revision changes. */
  readonly getSnapshot: (input: { readonly pageId: string }) => CanvasPageRevision | undefined;
  readonly subscribe: (input: { readonly pageId: string; readonly listener: () => void }) => () => void;
  /** Revision IDs are opaque to Canvas; the host owns their ordering. */
  readonly isNewer: (input: { readonly incoming: string; readonly current: string }) => boolean;
}

export interface CanvasEditorPorts extends CanvasViewPorts {
  readonly store: CanvasPageStorePort;
  readonly incomingRevision?: CanvasIncomingRevisionPort;
  readonly appendOrder?: import('./core/rebase-canvas.js').CanvasAppendOrder;
  readonly palette: readonly CanvasPaletteItem[];
  readonly newNodeId: () => string;
  readonly settings?: (props: CanvasSettingsProps) => ReactNode;
  readonly dataOptions?: CanvasDataOptions;
  readonly bindingDetails?: CanvasBindingDetailsPort;
  readonly schemaFor?: CanvasSchemaFor;
  /** Called with the loaded draft and after every change to it. */
  readonly onDraftChange?: (input: { readonly pageId: string; readonly document: CanvasDocument }) => void;
  readonly copy?: (input: { readonly pageId: string; readonly document: CanvasDocument }) => void;
  readonly translate?: (text: string) => string;
}
