/**
 * @file `<SortableGroups>`: the drag context for reorderable groups of items. The host renders its
 * `<SortableGroup>` and `<SortableItem>` children in their default order; this shows them in the
 * saved `order` and reports every change as the new order plus the one command that made it.
 */
import { DndContext, DragOverlay, MeasuringStrategy, type DragEndEvent, type DragStartEvent, type SensorDescriptor } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  applySortableCommand, mergeSortableOrder, SortableCommandError, sortableHandle,
  type SortableCommand, type SortableGroupOrder, type SortableLayout, type SortableOrder, type SortableTarget,
} from '../index.js';
import { commandFailureMessage, commandMessage, dragAnnouncements, dragInstructions, useSaveAnnouncement } from './announce.js';
import { collectSortable, type SortableChildren } from './collect.js';
import { createSortableCollision } from './collision.js';
import { labelOf, rowElement, rowFocusable, SortableNavContext, type MenuRequest, type SortableNavValue } from './context.js';
import { RowMenu } from './RowMenu.js';
import { SortableGroup, SortableItem } from './rows.js';
import { useSortableSensors } from './sensors.js';
import { englishTranslate, type SortableTranslate } from './translate.js';
import { preventNativeDrag, useDrag } from './use-drag.js';

export interface SortableGroupsProps {
  /** The saved order. Groups and items it does not name keep their default (rendered) place. */
  order: SortableOrder;
  /**
   * Called once per committed move with the order to save and the command that produced it. Return
   * the save's promise to hold the move announcement until it commits; a rejection is announced as
   * a failed save instead. The rejection counts as handled, so report it or restore the order in
   * the host. Any other return value announces the move at once.
   */
  onOrderChange: (next: SortableOrder, info: { command: SortableCommand }) => unknown;
  /** Accessible name of the reorderable list. */
  label: string;
  /** Turns off dragging, the menu and the move keys (for example in a collapsed icon rail). */
  disabled?: boolean | undefined;
  /** `false` removes the "…" button and the right-click and Shift+F10 menu; dragging and Alt+Arrow stay. */
  menu?: boolean | undefined;
  /** Where the drag preview is drawn, for hosts whose styles are scoped to one element. Defaults to `document.body`. */
  overlayContainer?: Element | undefined;
  /** Replaces what follows the pointer during a drag; return nothing to keep the icon and label. Drawn inert and unannounced. */
  renderPreview?: ((target: SortableTarget) => ReactNode) | undefined;
  translate?: SortableTranslate | undefined;
  /** Replaces the default mouse, touch and keyboard sensors. */
  useSensorsHook?: (() => SensorDescriptor<object>[]) | undefined;
  useSortableGroupsHook?: typeof useSortableGroups | undefined;
  className?: string | undefined;
  children?: ReactNode;
}

const measuring = { droppable: { strategy: MeasuringStrategy.Always } };

/** Children are new objects every render; the layout only changes when the ids do. */
function useStableLayout(layout: SortableLayout): SortableLayout {
  const key = JSON.stringify(layout);
  return useMemo(() => JSON.parse(key) as SortableLayout, [key]);
}

/** After a menu or keyboard move, scroll the moved row into view and, if asked, focus it. */
function useReveal(root: RefObject<HTMLDivElement | null>, groups: readonly SortableGroupOrder[]) {
  const reveal = useRef<{ handle: string; focus: boolean }>(undefined);
  useLayoutEffect(() => {
    const target = reveal.current;
    reveal.current = undefined;
    const row = target && rowElement(root.current, target.handle);
    row?.scrollIntoView?.({ block: 'nearest' });
    if (target?.focus) rowFocusable(row ?? null)?.focus();
  }, [root, groups]);
  return reveal;
}

function useCommit({ props, layout, merged, collected, root }: {
  props: SortableGroupsProps; layout: SortableLayout; merged: SortableGroupOrder[]; collected: SortableChildren; root: RefObject<HTMLDivElement | null>;
}) {
  const t = props.translate ?? englishTranslate;
  const { status, announceAfter } = useSaveAnnouncement();
  const reveal = useReveal(root, merged);
  const commit = (command: SortableCommand, target: SortableTarget, { focus = false, before = merged }: { focus?: boolean; before?: readonly SortableGroupOrder[] } = {}) => {
    let next: SortableOrder;
    try {
      next = applySortableCommand({ order: props.order, defaults: layout, command });
    } catch (error) {
      // A command can outlive its rows when the host changes which items are visible.
      if (error instanceof SortableCommandError) return;
      throw error;
    }
    reveal.current = command.type === 'reset' ? undefined : { handle: sortableHandle(target), focus };
    announceAfter({
      saved: props.onOrderChange(next, { command }),
      done: commandMessage(collected, t, { command, target, before }),
      failed: commandFailureMessage(collected, t, { command, target }),
    });
  };
  return { t, status, commit };
}

// React 18 has no `inert` prop, so the attribute is set on the node.
const makeInert = (node: HTMLDivElement | null) => node?.setAttribute('inert', '');

function DragPreview({ target, nav, root, content }: {
  target: SortableTarget; nav: SortableNavValue; root: RefObject<HTMLDivElement | null>; content?: ReactNode;
}) {
  const icon = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const row = target.kind === 'item' ? rowElement(root.current, sortableHandle(target)) : null;
    const source = row?.querySelector('svg:not([data-part="menu-button"] svg)');
    icon.current?.replaceChildren(...source ? [source.cloneNode(true)] : []);
  }, [root, target]);
  if (content) return <div ref={makeInert} className="jini-sortable-preview" data-part="preview" data-kind={target.kind} data-custom="" aria-hidden="true">{content}</div>;
  return <div className="jini-sortable-preview" data-part="preview" data-kind={target.kind} aria-hidden="true">
    {target.kind === 'item' && <span data-part="preview-icon" ref={icon} />}
    <span data-part="preview-label">{labelOf(nav, target)}</span>
  </div>;
}

function useSortableGroups(props: SortableGroupsProps, root: RefObject<HTMLDivElement | null>) {
  const collected = collectSortable({ children: props.children, groupType: SortableGroup, itemType: SortableItem });
  const layout = useStableLayout(collected.layout);
  const merged = useMemo(() => mergeSortableOrder({ saved: props.order, defaults: layout }), [props.order, layout]);
  const { t, status, commit } = useCommit({ props, layout, merged, collected, root });
  const drag = useDrag({ merged, closed: collected.closed, onDrop: (command, target, before) => commit(command, target, { before }) });
  const [menu, setMenu] = useState<MenuRequest>();
  const nav: SortableNavValue = {
    groups: drag.groups, hasMenu: props.menu !== false, items: collected.items, labels: collected.labels, closed: collected.closed, disabled: Boolean(props.disabled),
    translate: t, dropInto: drag.dropInto, dragging: Boolean(drag.active), openMenu: setMenu, commit,
  };
  const closeMenu = (restore: boolean) => {
    if (menu && restore) rowFocusable(rowElement(root.current, sortableHandle(menu.target)))?.focus();
    setMenu(undefined);
  };
  return { collected, nav, drag, status, menu: props.disabled ? undefined : menu, closeMenu };
}

/** Read release coordinates before the dnd-kit sensor dispatches its end event. */
function createDragSession() {
  const collision = createSortableCollision();
  let listener: AbortController | undefined;
  let missed = false;
  const stop = () => listener?.abort();
  const start = ({ activatorEvent }: DragStartEvent) => {
    stop();
    collision.reset();
    missed = false;
    const target = activatorEvent.target;
    // Keyboard drags have no release point and continue using the sensor's target.
    if (!(target instanceof Element)) return;
    const controller = new AbortController();
    listener = controller;
    const options = { capture: true, once: true, signal: controller.signal };
    const check = (point: { clientX: number; clientY: number }) => {
      missed = collision.misses({ x: point.clientX, y: point.clientY });
    };
    // The mouse sensor listens on the document; touch stays on its original target. Captured releases reach the document too.
    // A captured pointer release also reaches the document when it ends outside the row.
    if (activatorEvent.type === 'pointerdown') target.ownerDocument.addEventListener('pointerup', check, options);
    if (activatorEvent.type === 'mousedown') target.ownerDocument.addEventListener('mouseup', check, options);
    if (activatorEvent.type === 'touchstart') target.addEventListener('touchend', (event) => {
      const point = (event as TouchEvent).changedTouches[0];
      // Ignore a malformed end event with no released touch and keep the sensor's last target.
      if (point) check(point);
    }, options);
  };
  const missedDrop = ({ over }: Pick<DragEndEvent, 'over'>) => missed || over === null;
  return { detect: collision.detect, start, stop, missedDrop };
}

/**
 * Reorderable groups of items, headless: the host's heading and row elements are rendered as they
 * are, wrapped in `data-part` hooks. Mouse drags start after 5 px, touch drags after a 250 ms
 * long-press, keyboard drags on Space. Right-click, "…" or Shift+F10 opens a move menu, and
 * Alt+ArrowUp/Down moves a row one step.
 */
export function SortableGroups(props: SortableGroupsProps): ReactNode {
  const { useSortableGroupsHook = useSortableGroups } = props;
  const root = useRef<HTMLDivElement>(null);
  const sensors = (props.useSensorsHook ?? useSortableSensors)();
  const { collected, nav, drag, status, menu, closeMenu } = useSortableGroupsHook(props, root);
  const [release] = useState(createDragSession);
  useEffect(() => release.stop, [release]);
  const handlers = {
    ...drag.handlers,
    onDragStart: (event: DragStartEvent) => { release.start(event); drag.handlers.onDragStart(event); },
    onDragEnd: (event: DragEndEvent) => {
      release.stop();
      // Treat a missed release as having no target before the drag turns it into a command.
      drag.handlers.onDragEnd(release.missedDrop(event) ? { ...event, over: null } : event);
    },
    onDragCancel: () => { release.stop(); drag.handlers.onDragCancel(); },
  };
  const accessibility = {
    announcements: dragAnnouncements(collected, nav.translate, release.missedDrop),
    screenReaderInstructions: dragInstructions(nav.translate, nav.hasMenu),
  };
  return <SortableNavContext.Provider value={nav}>
    <div ref={root} role="group" aria-label={props.label} className={['jini-sortable', props.className].filter(Boolean).join(' ')} data-part="root"
      data-dragging={drag.active ? drag.active.kind : undefined} data-disabled={props.disabled || undefined} onDragStart={preventNativeDrag}>
      <DndContext sensors={sensors} collisionDetection={release.detect} measuring={measuring} accessibility={accessibility} {...handlers}>
        <SortableContext items={nav.groups.map(({ id }) => sortableHandle({ kind: 'group', id }))} strategy={verticalListSortingStrategy}>
          {nav.groups.map(({ id }) => collected.groups.get(id))}
        </SortableContext>
        {typeof document !== 'undefined' && createPortal(<DragOverlay dropAnimation={null} className="jini-sortable-overlay">
          {drag.active && <DragPreview target={drag.active} nav={nav} root={root} content={props.renderPreview?.(drag.active)} />}
        </DragOverlay>, props.overlayContainer ?? document.body)}
      </DndContext>
      <span className="jini-sortable-status" data-part="status" role="status" aria-live="polite">{status}</span>
    </div>
    {menu && <RowMenu nav={nav} request={menu} onClose={closeMenu} />}
  </SortableNavContext.Provider>;
}
