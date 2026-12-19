/**
 * @file The DOM-free core: order model, merge with current groups and items, moves as commands, and
 * agent handles. The React adapter lives at `@jini-ai/ui/sortable/react`.
 */
export {
  SORTABLE_ORDER_VERSION, addDefaultIds, emptySortableOrder, mergeSortableOrder, parseSortableOrder, sameGroups, toSortableOrder,
  type SortableGroupOrder, type SortableLayout, type SortableOrder,
} from './core/order.js';
export {
  SortableCommandError, applySortableCommand, describeSortable, itemGroupCommands, parseSortableHandle, sortableHandle, stepSortableCommand,
  type SortableCommand, type SortablePosition, type SortableTarget,
} from './core/commands.js';
export { dropCommand, previewItemMove } from './core/drop.js';
