import { useEffect, useState, type ReactNode } from 'react';
import { canvasRootId, canvasParent, type CanvasDocument, type CanvasEdit } from './core/index.js';
import { canvasChildSlot } from './core/child-slots.js';
import { CanvasNodeControls, Palette, CanvasParentControl, selectionOrder } from './editor-controls.js';
import { CanvasNodeSettings } from './node-settings.js';
import type { CanvasEditorPorts, CanvasPaletteItem, CanvasSettingsProps } from './ports.js';
import { useCanvasPage } from './use-canvas-page.js';
import { ViewCanvas } from './ViewCanvas.js';

export interface CanvasEditorProps {
  readonly pageId: string;
  readonly ports: CanvasEditorPorts;
}

type ReadyEditor = Pick<ReturnType<typeof useCanvasPage>, 'apply' | 'save' | 'error' | 'saving' | 'discardDraft'>;
type EditorProps = CanvasEditorProps & ReadyEditor & {
  readonly document: CanvasDocument; readonly conflict: boolean; readonly rebased: boolean;
};

const plainText = (text: string): string => text;

function Settings({ ports, settings }: { ports: CanvasEditorPorts; settings: CanvasSettingsProps }): ReactNode {
  if (ports.settings) return ports.settings(settings);
  return <CanvasNodeSettings {...settings} catalog={ports.catalog} dataOptions={ports.dataOptions}
    bindingDetails={ports.bindingDetails} schemaFor={ports.schemaFor} translate={ports.translate} />;
}

function SaveControls({ pageId, ports, document, saving, conflict, rebased, error, save, discardDraft }: EditorProps): ReactNode {
  const t = ports.translate ?? plainText;
  return <>
    <button type="button" disabled={saving || conflict} onClick={() => void save()}>{t('Save page')}</button>
    {ports.copy && <button type="button" onClick={() => ports.copy?.({ pageId, document })}>{t('Copy page')}</button>}
    {rebased && !conflict && <p role="status">{t('Draft rebased onto a newer revision. Review it before saving again.')}</p>}
    {conflict && <p role="status">{t('The newer revision conflicts with this draft.')}
      {' '}<button type="button" onClick={discardDraft}>{t('Discard draft and load latest')}</button></p>}
    {error && <p role="alert">{t(error)}</p>}
  </>;
}

function applyPaletteItem({ item, selected, document, ports, apply }: {
  item: CanvasPaletteItem; selected: string; document: CanvasDocument; ports: CanvasEditorPorts;
  apply: (edit: CanvasEdit) => boolean;
}): string | undefined {
  const node = document.nodes.find(entry => entry.id === selected)!;
  const slot = canvasChildSlot({ catalog: ports.catalog, component: node.component });
  const parentId = slot ? selected : canvasParent({ document, id: selected })?.id ?? canvasRootId(document);
  const id = ports.newNodeId();
  const insert = item.create({ id, newNodeId: ports.newNodeId });
  return apply({ ...insert, kind: 'insert', parentId }) ? insert.node.id : undefined;
}

function EditorBody(props: EditorProps): ReactNode {
  const { pageId, ports, document, apply, saving } = props;
  const t = ports.translate ?? plainText;
  const [selection, select] = useState(() => canvasRootId(document));
  const [settings, setSettings] = useState(false);
  const ordered = selectionOrder(document);
  const node = (ordered.find(item => item.node.id === selection) ?? ordered[0]!).node;
  const close = (): void => setSettings(false);
  const add = (item: CanvasPaletteItem): void => {
    const id = applyPaletteItem({ item, selected: node.id, document, ports, apply });
    if (id) select(id);
  };
  return <section className="jini-canvas-editor" aria-label={t('Page editor')}>
    <fieldset disabled={saving}>
      <label>{t('Page title')} <input value={document.title} onChange={event =>
        apply({ kind: 'title', title: event.currentTarget.value })} /></label>
      <Palette items={ports.palette} add={add} t={t} />
      <label>{t('Selected component')} <select value={node.id} onChange={event => { select(event.currentTarget.value); close(); }}>
        {ordered.map(({ node: item, depth }) =>
          <option key={item.id} value={item.id}>{'— '.repeat(depth)}{item.label ?? item.id} ({item.component})</option>)}
      </select></label>
      <CanvasParentControl document={document} node={node} apply={apply} catalog={ports.catalog} translate={t} />
      <CanvasNodeControls document={document} node={node} apply={apply} onSelect={select}
        onSettings={() => setSettings(true)} translate={t} />
      {settings && <Settings key={node.id} ports={ports} settings={{ document, node, apply, close }} />}
    </fieldset>
    <SaveControls {...props} />
    <ViewCanvas pageId={pageId} ports={ports} document={document} mode="preview" />
  </section>;
}

function EditorPage({ pageId, ports, usePageHook = useCanvasPage }: CanvasEditorProps & { usePageHook?: typeof useCanvasPage }): ReactNode {
  const editor = usePageHook({ pageId, store: ports.store, catalog: ports.catalog, incomingRevision: ports.incomingRevision, appendOrder: ports.appendOrder });
  const t = ports.translate ?? plainText;
  const draft = editor.state.status === 'ready' ? editor.state.draft : undefined;
  // Only a new draft or page is news; a host passing a fresh callback each render is not.
  useEffect(() => {
    if (draft) ports.onDraftChange?.({ pageId, document: draft });
  }, [pageId, draft]);
  if (editor.state.status === 'loading') return <p role="status">{t('Loading page…')}</p>;
  if (editor.state.status !== 'ready') return <p role="alert">{t('Could not load a valid page for this catalog.')}</p>;
  const { conflict, rebased } = editor.state;
  return <EditorBody pageId={pageId} ports={ports} {...editor} document={editor.state.draft} conflict={Boolean(conflict)} rebased={Boolean(rebased)} />;
}

export function CanvasEditor(props: CanvasEditorProps): ReactNode {
  // Each page owns its draft and in-flight revision state.
  return <EditorPage key={props.pageId} {...props} />;
}
