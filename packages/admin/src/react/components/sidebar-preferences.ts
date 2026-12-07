import { ToolInputError } from '@jini-ai/core';
import type {
  SidebarAgentOptions, SidebarCustomizationKit, SidebarOrder, SidebarOrderLayout, SidebarSortCommand, SidebarTranslate,
} from './sidebar-customization-kit.js';
import type { AdminNavGroup } from '../../core/manifest/rules.js';

export interface SidebarPreferences {
  readonly order: SidebarOrder;
  readonly hiddenItemIds: readonly string[];
}

export interface SidebarPreferencesPort {
  load(): Promise<SidebarPreferences>;
  save(prefs: SidebarPreferences): Promise<void>;
}

export interface SidebarCustomizationOptions {
  readonly port: SidebarPreferencesPort;
  readonly sortable: SidebarCustomizationKit;
  /** Supply stable IDs when group labels can change, for example when translating the sidebar. */
  readonly getGroupId?: (group: AdminNavGroup, index: number) => string;
  readonly translate?: SidebarTranslate;
  readonly agent?: SidebarAgentOptions;
}

export interface SidebarLinkMove {
  readonly itemId: string;
  readonly groupId?: string | undefined;
  readonly index?: number | undefined;
}

export type SidebarAction =
  | { readonly type: 'sort'; readonly command: SidebarSortCommand }
  | { readonly type: 'reorder'; readonly move: SidebarLinkMove }
  | { readonly type: 'visibility'; readonly itemId: string; readonly visible: boolean }
  | { readonly type: 'reset' };

export const SIDEBAR_LOAD_NOTICE = 'Could not load sidebar preferences. Default links are shown.';
export const SIDEBAR_SAVE_NOTICE = 'Could not save sidebar preferences.';
export const defaultSidebarPreferences = (sortable: SidebarCustomizationKit): SidebarPreferences => ({
  order: sortable.emptySortableOrder(), hiddenItemIds: [],
});

export function normalizeSidebarPreferences({ prefs, sortable }: { prefs: SidebarPreferences; sortable: SidebarCustomizationKit }): SidebarPreferences {
  return { order: sortable.parseSortableOrder({ stored: prefs.order }), hiddenItemIds: [...new Set(prefs.hiddenItemIds)] };
}

function groupId(group: AdminNavGroup, index: number): string {
  return group.label ?? '@ungrouped:' + index;
}

export function sidebarDefaults({ groups }: { groups: readonly AdminNavGroup[] },
  { getGroupId = groupId }: Pick<SidebarCustomizationOptions, 'getGroupId'> = {},
): SidebarOrderLayout {
  return groups.map((group, index) => ({ id: getGroupId(group, index), items: group.items.map(({ id }) => id) }));
}

function itemMove({ prefs, defaults, sortable }: ChangeInput, { itemId, groupId, index }: SidebarLinkMove): SidebarSortCommand {
  const groups = sortable.mergeSortableOrder({ saved: prefs.order, defaults });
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

function visibility(prefs: SidebarPreferences, defaults: SidebarOrderLayout, { itemId, visible }: Extract<SidebarAction, {type: 'visibility'}>): SidebarPreferences {
  if (!defaults.some(({ items }) => items.includes(itemId))) throw new ToolInputError({ message: 'That sidebar link is not available.' });
  const hidden = new Set(prefs.hiddenItemIds);
  if (visible) hidden.delete(itemId);
  else hidden.add(itemId);
  return { ...prefs, hiddenItemIds: [...hidden] };
}

interface ChangeInput {
  prefs: SidebarPreferences;
  defaults: SidebarOrderLayout;
  sortable: SidebarCustomizationKit;
}

export function changeSidebarPreferences({ prefs, defaults, sortable, action }: ChangeInput & { action: SidebarAction }): SidebarPreferences {
  if (action.type === 'reset') return defaultSidebarPreferences(sortable);
  if (action.type === 'visibility') return visibility(prefs, defaults, action);
  const command = action.type === 'sort' ? action.command : itemMove({ prefs, defaults, sortable }, action.move);
  if (command.type === 'reset') return defaultSidebarPreferences(sortable);
  // Use the full layout for every move. The drag adapter sees only visible items, but hiding a
  // link must not erase a saved cross-group move or shift its position by itself.
  return { ...prefs, order: sortable.applySortableCommand({ order: prefs.order, defaults, command }) };
}
