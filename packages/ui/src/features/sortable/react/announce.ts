/**
 * @file What screen readers hear: dnd-kit's live announcements during a drag, and a polite status
 * after every committed move (drop, menu, Alt+Arrow), all through the host's `translate`.
 */
import type { Announcements, DragEndEvent, ScreenReaderInstructions } from '@dnd-kit/core';
import { useRef, useState } from 'react';
import { parseSortableHandle, type SortableCommand, type SortableGroupOrder, type SortableTarget } from '../index.js';
import { labelOf, type SortableNavValue } from './context.js';
import type { SortableTranslate } from './translate.js';

type Labels = Pick<SortableNavValue, 'labels'>;

function nameOf(labels: Labels, id: string | number) {
  const target = parseSortableHandle({ handle: String(id) });
  return target ? labelOf(labels, target) : String(id);
}

export function dragAnnouncements(labels: Labels, t: SortableTranslate, missedDrop: (event: Pick<DragEndEvent, 'over'>) => boolean): Announcements {
  return {
    onDragStart: ({ active }) => t('Picked up {name}.', { name: nameOf(labels, active.id) }),
    onDragOver: ({ active, over }) => (over
      ? t('{name} is over {target}.', { name: nameOf(labels, active.id), target: nameOf(labels, over.id) })
      : ''),
    // Clear the previous drag announcement without speaking a drop that never happened.
    onDragEnd: ({ active, over }) => missedDrop({ over }) ? '' : t('Dropped {name}.', { name: nameOf(labels, active.id) }),
    onDragCancel: ({ active }) => t('Stopped moving {name}.', { name: nameOf(labels, active.id) }),
  };
}

export function dragInstructions(t: SortableTranslate, hasMenu = true): ScreenReaderInstructions {
  return { draggable: t(hasMenu
    ? 'To move this, press Space, then use the arrow keys. Press Space again to drop it, or Escape to cancel. Shift+F10 opens more move options.'
    : 'To move this, press Space, then use the arrow keys. Press Space again to drop it, or Escape to cancel.') };
}

/** The status after a committed command. `before` is the order the command was applied to. */
export function commandMessage(labels: Labels, t: SortableTranslate, { command, target, before }: {
  command: SortableCommand; target: SortableTarget; before: readonly SortableGroupOrder[];
}): string {
  if (command.type === 'reset') return t('Order reset.');
  const name = labelOf(labels, target);
  const home = before.find(({ items }) => items.includes(target.id))?.id;
  if (command.type === 'move-item' && command.group !== home) {
    return t('Moved {name} to {group}.', { name, group: labelOf(labels, { kind: 'group', id: command.group }) });
  }
  return t('Moved {name}.', { name });
}

/** The status when a host's save of a command rejects. */
export function commandFailureMessage(labels: Labels, t: SortableTranslate, { command, target }: {
  command: SortableCommand; target: SortableTarget;
}): string {
  if (command.type === 'reset') return t('Could not save the order reset.');
  return t('Could not save the move of {name}.', { name: labelOf(labels, target) });
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as Partial<PromiseLike<unknown>> | null | undefined)?.then === 'function';
}

/** A polite live region's text. Clearing first makes a repeated message speak again. */
export function useStatus(): { status: string; announce: (message: string) => void } {
  const [status, setStatus] = useState('');
  const announce = (message: string) => { setStatus(''); requestAnimationFrame(() => setStatus(message)); };
  return { status, announce };
}

/**
 * {@link useStatus} for a change that may still be saving. A success that a newer change has
 * overtaken is not announced, since it would describe an outdated order; a failure always is.
 */
export function useSaveAnnouncement() {
  const { status, announce } = useStatus();
  const latest = useRef(0);
  const announceAfter = ({ saved, done, failed }: { saved: unknown; done: string; failed: string }) => {
    const current = ++latest.current;
    if (!isThenable(saved)) { announce(done); return; }
    saved.then(() => { if (current === latest.current) announce(done); }, () => announce(failed));
  };
  return { status, announceAfter };
}
