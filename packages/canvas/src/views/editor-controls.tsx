import type { FormEvent, ReactNode } from 'react';
import { canvasRootId, canvasParent, type CanvasCatalog, type CanvasDocument, type CanvasNode } from './core/index.js';
import { canvasChildSlot } from './core/child-slots.js';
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
  visit(canvasRootId(document), 0);
  return ordered;
}

const plainText: CanvasText = text => text;

type NodeEdit = Pick<CanvasSettingsProps, 'document' | 'node' | 'apply'>;

export interface CanvasNodeControlsProps extends NodeEdit {
  /** Called with the container's ID after the node is removed, so a host can move its selection. */
  readonly onSelect?: ((id: string) => void) | undefined;
  /** Omit to leave out the "Component settings" button. */
  readonly onSettings?: (() => void) | undefined;
  readonly translate?: CanvasText | undefined;
}

/** Move a node among its siblings or remove it. `CanvasEditor` draws these; a host's own dialog can too. */
export function CanvasNodeControls(
  { document, node, apply, onSelect, onSettings, translate: t = plainText }: CanvasNodeControlsProps,
): ReactNode {
  const parent = canvasParent({ document, id: node.id });
  const siblings = parent?.children ?? [];
  const index = siblings.indexOf(node.id);
  const move = (offset: number): void => {
    if (parent) apply({ kind: 'move', id: node.id, parentId: parent.id, index: index + offset });
  };
  return <>
    {onSettings && <button type="button" onClick={onSettings}>{t('Component settings')}</button>}
    <button type="button" disabled={index <= 0} onClick={() => move(-1)}>{t('Move up')}</button>
    <button type="button" disabled={index < 0 || index >= siblings.length - 1} onClick={() => move(1)}>{t('Move down')}</button>
    <button type="button" disabled={!parent} onClick={() => {
      if (parent && apply({ kind: 'remove', id: node.id })) onSelect?.(parent.id);
    }}>{t('Remove component')}</button>
  </>;
}

export interface CanvasParentControlProps extends NodeEdit {
  readonly catalog: CanvasCatalog;
  readonly translate?: CanvasText | undefined;
}

/** Move a node into another container. Draws nothing for the root, which has no parent. */
export function CanvasParentControl(
  { document, node, apply, catalog, translate: t = plainText }: CanvasParentControlProps,
): ReactNode {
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
