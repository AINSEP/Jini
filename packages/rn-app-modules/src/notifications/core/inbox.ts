/**
 * @file Pure inbox presentation helpers shared by the native view and its tests.
 */
import type { ListPage } from '@jini-ai/core/list-page';
import type { InboxItem, NotificationPreferences } from './contracts.js';

/**
 * The items the view should show. `unreadOnly` is the one persisted in-app preference in this
 * slice; when it is on, read items are hidden (they remain in the store).
 *
 * @example visibleInboxItems({ page, preferences: { revision: 0, inbox: { unreadOnly: true } } });
 * @complexity O(items on the page).
 */
export function visibleInboxItems(required: {
  page: ListPage<InboxItem>;
  preferences: NotificationPreferences;
}): readonly InboxItem[] {
  return required.preferences.inbox.unreadOnly
    ? required.page.items.filter(item => item.readAt === null)
    : required.page.items;
}
