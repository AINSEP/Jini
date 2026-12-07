import type { FormEvent, ReactNode } from 'react';
import { CANVAS_ROOT, canvasParent, type CanvasCatalog, type CanvasDocument, type CanvasNode } from './core/index.js';
import { canvasChildSlot } from './core/child-slots.js';
import { isCanvasJsonObject } from './core/document.js';
import type { CanvasPaletteItem, CanvasSettingsProps } from './ports.js';

export type CanvasText = (text: string) => string;

export function selectionOrder(document: CanvasDocument): readonly { node: CanvasNode; depth: number }[] {
  const nodes = new Map(document.nodes.map(node => [node.id, node]));
  const ordered: { node: CanvasNode; depth: number }[] = [];
  const visit = (id: string, depth: number): void => {
    // The editor only receives validated trees, so every child exists and depth is bounded.
    const node = nodes.get(id)!;
    ordered.push({ node, depth });
    for (const child of node.children ?? []) visit(child, depth + 1);
  };
  visit(CANVAS_ROOT, 0);
  return ordered;
}

export function NodeControls({ document, node, apply, select, settings, t }: Pick<CanvasSettingsProps, 'document' | 'node' | 'apply'> & {
  select: (id: string) => void; settings: () => void; t: CanvasText;
}): ReactNode {
  const parent = canvasParent({ document, id: node.id });
  const siblings = parent?.children ?? [];
  const index = siblings.indexOf(node.id);
  const move = (offset: number): void => {
    if (parent) apply({ kind: 'move', id: node.id, parentId: parent.id, index: index + offset });
  };
  return <>
    <button type="button" onClick={settings}>{t('Component settings')}</button>
    <button type="button" disabled={index <= 0} onClick={() => move(-1)}>{t('Move up')}</button>
    <button type="button" disabled={index < 0 || index >= siblings.length - 1} onClick={() => move(1)}>{t('Move down')}</button>
    <button type="button" disabled={!parent} onClick={() => {
      if (parent && apply({ kind: 'remove', id: node.id })) select(parent.id);
    }}>{t('Remove component')}</button>
  </>;
}

export function ParentControl({ document, node, apply, catalog, t }: Pick<CanvasSettingsProps, 'document' | 'node' | 'apply'> & {
  catalog: CanvasCatalog; t: CanvasText;
}): ReactNode {
  const parent = canvasParent({ document, id: node.id });
  if (!parent) return null;
  const containers = selectionOrder(document).filter(({ node: item }) =>
    item.id !== node.id && canvasChildSlot({ catalog, component: item.component }));
  return <label>{t('Parent component')} <select value={parent.id} onChange={event => {
    const target = document.nodes.find(item => item.id === event.currentTarget.value);
    if (target && target.id !== parent.id) apply({
      kind: 'move', id: node.id, parentId: target.id, index: target.children?.length ?? 0,
    });
  }}>
    {containers.map(({ node: item, depth }) =>
      <option key={item.id} value={item.id}>{'— '.repeat(depth)}{item.label ?? item.id}</option>)}
  </select></label>;
}

export function Palette({ items, add, t }: {
  items: readonly CanvasPaletteItem[]; add: (item: CanvasPaletteItem) => void; t: CanvasText;
}): ReactNode {
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const component = new FormData(event.currentTarget).get('component');
    const item = items.find(entry => entry.component === component);
    if (item) add(item);
  };
  if (!items.length) return null;
  return <form onSubmit={submit}>
    <label>{t('Component palette')} <select name="component">{items.map(item =>
      <option key={item.component} value={item.component}>{item.label}</option>)}</select></label>
    <button type="submit">{t('Add component')}</button>
  </form>;
}

function parseSettings(value: FormDataEntryValue | null): unknown {
  try { return typeof value === 'string' ? JSON.parse(value) : undefined; }
  catch { return undefined; }
}

export function DefaultSettings({ node, apply, close, onInvalid, t }: CanvasSettingsProps & {
  t: CanvasText; onInvalid: () => void;
}): ReactNode {
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const props = parseSettings(form.get('props'));
    if (!isCanvasJsonObject(props)) return onInvalid();
    const label = form.get('label');
    const edit = { kind: 'configure' as const, id: node.id, props, ...(label ? { label: String(label) } : {}) };
    if (apply(edit)) close();
  };
  return <form onSubmit={submit}>
    <label>{t('Component label')} <input name="label" defaultValue={node.label} /></label>
    <label>{t('Properties JSON')} <textarea name="props" defaultValue={JSON.stringify(node.props, null, 2)} /></label>
    <button type="submit">{t('Apply settings')}</button>
    <button type="button" onClick={close}>{t('Close settings')}</button>
  </form>;
}
