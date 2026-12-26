/**
 * @module react/components/VibecodingWorkbench
 *
 * The composed convenience component: owns a `VibecodingSession` (via `useVibecodingSession`) and
 * wires it into `PartsViewer` (the file viewer) and `DocumentPreview` (the renderer) plus an
 * undo/redo toolbar, the same "headless hook + presentational pieces + one drop-in pane" shape
 * `@jini-ai/chat/react`'s `<ChatPane>` uses over its own headless primitives. A host that wants a
 * different layout composes `PartsViewer`/`DocumentPreview`/`useVibecodingSession` directly instead
 * — this component does not own anything those three don't already expose.
 */
import { observed } from '@jini-ai/core/errors/idioms';
import { useEffect, useState, type CSSProperties } from 'react';
import type { PartId, PartRef } from '../../core/types.js';
import type { VibecodingSession } from '../session.js';
import { useVibecodingSession, type UseVibecodingSessionResult } from '../use-vibecoding-session.js';
import { PartsViewer } from './PartsViewer.js';
import { DocumentPreview } from './DocumentPreview.js';

export interface VibecodingWorkbenchProps {
  readonly session: VibecodingSession;
  /**
   * Host-supplied whole-document HTML for the preview pane. Omitted, the preview instead shows the
   * SELECTED part's own content — see `./DocumentPreview.js`'s doc for why a generic `EditTarget`
   * has no "whole document" verb this component could read on its own. A host built on the
   * `html` region target (`../../html/regions.ts`) already holds the composed document as its own
   * `HtmlDocumentStore` state and is the natural place to supply this.
   */
  readonly documentHtml?: string;
  readonly className?: string;
  readonly style?: CSSProperties;
}

const ROOT_STYLE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  height: '100%',
  minHeight: 0,
  border: '1px solid #e2e5ea',
  borderRadius: 8,
  overflow: 'hidden',
  background: '#fff',
};

const TOOLBAR_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '6px 10px',
  borderBottom: '1px solid #e2e5ea',
  fontSize: 12,
  fontFamily: 'ui-sans-serif, system-ui, sans-serif',
  color: '#374151',
};

const BUTTON_STYLE: CSSProperties = {
  font: 'inherit',
  border: '1px solid #d0d5dd',
  background: '#fff',
  borderRadius: 6,
  padding: '3px 10px',
  cursor: 'pointer',
};

const BUTTON_DISABLED_STYLE: CSSProperties = { ...BUTTON_STYLE, opacity: 0.5, cursor: 'default' };

const ERROR_STYLE: CSSProperties = { color: '#b42318', marginLeft: 'auto' };

const BODY_STYLE: CSSProperties = { display: 'flex', flex: 1, minHeight: 0 };
const PANE_STYLE: CSSProperties = { flex: 1, minWidth: 0, minHeight: 0, borderRight: '1px solid #e2e5ea' };
const PREVIEW_PANE_STYLE: CSSProperties = { flex: 1, minWidth: 0, minHeight: 0 };

type WorkbenchSelection = { session: VibecodingSession; id: PartId };
type LoadedPart = { selection: WorkbenchSelection | null; parts: readonly PartRef[]; content?: string };

function selectedPartId(selection: WorkbenchSelection | null, session: VibecodingSession, parts: readonly PartRef[]): PartId | null {
  return selection?.session === session && parts.some(part => part.id === selection.id) ? selection.id : null;
}

function loadSelectedPart({ selection, selectedId, parts, readPart, setLoaded }: {
  selection: WorkbenchSelection | null;
  selectedId: PartId | null;
  parts: readonly PartRef[];
  readPart: VibecodingSession['readPart'];
  setLoaded: (loaded: LoadedPart) => void;
}) {
  if (selectedId === null) return undefined;
  let cancelled = false;
  observed({ promise: readPart({ id: selectedId }).then(
    content => {
      if (!cancelled) setLoaded({ selection, parts, content });
    },
    () => {
      // `lastError` on the session snapshot already surfaces this — see `useVibecodingSession`'s
      // own doc for why a rejection here is not rethrown into an unhandled effect error.
      if (!cancelled) setLoaded({ selection, parts });
    },
  ) });
  return () => { cancelled = true; };
}

function contentForSelection({ selectedId, partContent, loaded, selection, parts, lastError }: {
  selectedId: PartId | null;
  partContent: ReadonlyMap<PartId, string>;
  loaded: LoadedPart | null;
  selection: WorkbenchSelection | null;
  parts: readonly PartRef[];
  lastError: string | undefined;
}) {
  if (selectedId === null) return { selectedContent: undefined, contentLoading: false };
  const current = loaded?.selection === selection && loaded.parts === parts ? loaded : null;
  const selectedContent = partContent.get(selectedId) ?? (lastError === undefined ? current?.content : undefined);
  return { selectedContent, contentLoading: !current && selectedContent === undefined };
}

function WorkbenchToolbar({ canUndo, canRedo, lastError, undo, redo }: Pick<UseVibecodingSessionResult, 'canUndo' | 'canRedo' | 'lastError' | 'undo' | 'redo'>) {
  // The session displays replay failures through lastError and also rejects the action.
  const replay = (action: typeof undo) => observed({ promise: action() });
  return (
    <div style={TOOLBAR_STYLE}>
      <button type="button" style={canUndo ? BUTTON_STYLE : BUTTON_DISABLED_STYLE} disabled={!canUndo} onClick={() => replay(undo)}>
        Undo
      </button>
      <button type="button" style={canRedo ? BUTTON_STYLE : BUTTON_DISABLED_STYLE} disabled={!canRedo} onClick={() => replay(redo)}>
        Redo
      </button>
      {lastError ? <span style={ERROR_STYLE}>{lastError}</span> : null}
    </div>
  );
}

/**
 * A ready-to-drop-in pane combining the file viewer, the live renderer, and undo/redo controls
 * over one `session`.
 *
 * Selection is local UI state, not part of `VibecodingSession` — a session describes the artifact,
 * not which part a particular viewer happens to have open, and a host rendering two workbenches
 * over the same session (unlikely today, but not precluded) should not have them fight over one
 * shared selection.
 *
 * @complexity O(parts.length) to render the viewer; content fetches are cached — see `../session.js`.
 */
export function VibecodingWorkbench({ session, documentHtml, className, style, useVibecodingSessionHook = useVibecodingSession }: VibecodingWorkbenchProps & { useVibecodingSessionHook?: typeof useVibecodingSession }) {
  const { parts, partContent, canUndo, canRedo, lastError, readPart, undo, redo } = useVibecodingSessionHook({ session });
  const [selection, setSelection] = useState<WorkbenchSelection | null>(null);
  const selectedId = selectedPartId(selection, session, parts);
  useEffect(() => {
    if (selectedId === null) setSelection(null);
  }, [selectedId]);
  const [loaded, setLoaded] = useState<LoadedPart | null>(null);

  // Re-fetches on part-list or selection changes so a chat-driven edit or history replay to
  // the currently open part shows up immediately: in a default session, `readPart` resolves from `session`'s cache
  // (already updated by `applyEdits`/`undo`/`redo` themselves — see `../session.js`), so this is a
  // cache hit, not a host round trip, whenever the edit is what triggered the re-render.
  // Project reads check the host for external changes and evict other parts, so a cache change
  // must never trigger another read.
  useEffect(() => loadSelectedPart({ selection, selectedId, parts, readPart, setLoaded }),
    [selection, selectedId, readPart, parts]);

  const { selectedContent, contentLoading } = contentForSelection({ selectedId, partContent, loaded, selection, parts, lastError });
  const previewHtml = documentHtml ?? selectedContent ?? '';

  return (
    <div className={className} style={style ? { ...ROOT_STYLE, ...style } : ROOT_STYLE}>
      <WorkbenchToolbar canUndo={canUndo} canRedo={canRedo} lastError={lastError} undo={undo} redo={redo} />
      <div style={BODY_STYLE}>
        <div style={PANE_STYLE}>
          <PartsViewer
            parts={parts}
            selectedId={selectedId}
            onSelect={id => setSelection({ session, id })}
            // Conditionally spread rather than `content={selectedContent}`: this workspace's
            // `exactOptionalPropertyTypes` treats an explicit `undefined` value as distinct from an
            // omitted key, and `PartsViewerProps.content` means the latter. Mirrors the same
            // conditional-spread pattern `@jini-ai/ui`'s `features/connectors/rules.ts` uses for
            // identical reasons.
            {...(selectedContent !== undefined ? { content: selectedContent } : {})}
            contentLoading={contentLoading}
            style={{ height: '100%' }}
          />
        </div>
        <div style={PREVIEW_PANE_STYLE}>
          <DocumentPreview html={previewHtml} />
        </div>
      </div>
    </div>
  );
}
