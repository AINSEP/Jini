import { ToolInputError } from '@jini-ai/core';
import type { SidebarOrderModel, SortableCommand, SortableLayout, SortableOrder } from './sidebar-customization-kit.js';

export interface SidebarPreferences {
  readonly order: SortableOrder;
  readonly hiddenItemIds: readonly string[];
}

export interface SidebarPreferencesPort {
  load(): Promise<SidebarPreferences>;
  save(prefs: SidebarPreferences): Promise<void>;
}

export interface SidebarLinkMove {
  readonly itemId: string;
  readonly groupId?: string | undefined;
  readonly index?: number | undefined;
}

export type SidebarAction =
  | { readonly type: 'sort'; readonly command: SortableCommand }
  | { readonly type: 'reorder'; readonly move: SidebarLinkMove }
  | { readonly type: 'visibility'; readonly itemId: string; readonly visible: boolean }
  | { readonly type: 'reset' };

export const SIDEBAR_LOAD_NOTICE = 'Could not load sidebar preferences. Default links are shown.';
export const SIDEBAR_SAVE_NOTICE = 'Could not save sidebar preferences.';
export function defaultSidebarPreferences({ model }: { model: SidebarOrderModel }): SidebarPreferences {
  return { order: model.emptySortableOrder(), hiddenItemIds: [] };
}

export function normalizeSidebarPreferences({ prefs, model }: { prefs: SidebarPreferences; model: SidebarOrderModel }): SidebarPreferences {
  return { order: model.parseSortableOrder({ stored: prefs.order }), hiddenItemIds: [...new Set(prefs.hiddenItemIds)] };
}

function itemMove({ prefs, defaults, model }: ChangeInput, { itemId, groupId, index }: SidebarLinkMove): SortableCommand {
  const groups = model.mergeSortableOrder({ saved: prefs.order, defaults });
  const home = groups.find(({ items }) => items.includes(itemId));
  const target = groupId === undefined ? home : groups.find(({ id }) => id === groupId);
  if (!home || !target) throw new ToolInputError({ message: 'That sidebar link or group is not available.' });
  // The index is a final position, so count the destination with the moving link removed.
  const siblings = target.items.filter((id) => id !== itemId);
  const position = index ?? siblings.length;
  if (!Number.isInteger(position) || position < 0 || position > siblings.length) {
    throw new ToolInputError({ message: 'The sidebar index is outside the destination group.' });
  }
  return { type: 'move-item', item: itemId, group: target.id, anchor: siblings[position], position: 'before' };
}

function visibility(prefs: SidebarPreferences, defaults: SortableLayout, { itemId, visible }: Extract<SidebarAction, {type: 'visibility'}>): SidebarPreferences {
  if (!defaults.some(({ items }) => items.includes(itemId))) throw new ToolInputError({ message: 'That sidebar link is not available.' });
  const hidden = new Set(prefs.hiddenItemIds);
  if (visible) hidden.delete(itemId);
  else hidden.add(itemId);
  return { ...prefs, hiddenItemIds: [...hidden] };
}

interface ChangeInput {
  prefs: SidebarPreferences;
  defaults: SortableLayout;
  model: SidebarOrderModel;
}

export function changeSidebarPreferences({ prefs, defaults, action, model }: ChangeInput & { action: SidebarAction }): SidebarPreferences {
  if (action.type === 'reset') return defaultSidebarPreferences({ model });
  if (action.type === 'visibility') return visibility(prefs, defaults, action);
  const command = action.type === 'sort' ? action.command : itemMove({ prefs, defaults, model }, action.move);
  if (command.type === 'reset') return defaultSidebarPreferences({ model });
  // Use the full layout for every move. The drag adapter sees only visible items, but hiding a
  // link must not erase a saved cross-group move or shift its position by itself.
  return { ...prefs, order: model.applySortableCommand({ order: prefs.order, defaults, command }) };
}
