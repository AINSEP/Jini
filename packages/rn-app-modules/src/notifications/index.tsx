/**
 * @file The thin React Native inbox and preferences view.
 *
 * Controlled on purpose: the host binds `@jini-ai/rn-app-modules/notifications/core` to its
 * member scope, passes the current page, accumulates pages if it wants more, and receives
 * callbacks. The view owns no store, no transport and no scope, and it styles only through
 * host-overridable props.
 *
 * Only delivered in-app behavior is shown: the inbox and the persisted unread-only preference.
 * External channel controls wait for their real provider bindings.
 *
 * This entry is reachable only through the `react-native` export condition.
 */
import type { ReactElement } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import type { ListPage } from '@jini-ai/core/list-page';
import type { InboxItem, NotificationPreferences, NotificationPreferencesValue } from './core/index.js';
import { visibleInboxItems } from './core/index.js';

/** Host theme colors. Every field is optional; defaults stay neutral. */
export interface NotificationsViewTheme {
  readonly accentColor?: string;
  readonly backgroundColor?: string;
  readonly mutedTextColor?: string;
}

/** One style override. Values use React Native's structural style shape. */
export type NotificationsViewStyle = Readonly<Record<string, string | number | undefined>>;

/** Per-part style overrides; each replaces that part's default. */
export interface NotificationsViewStyles {
  readonly container?: NotificationsViewStyle;
  readonly content?: NotificationsViewStyle;
  readonly header?: NotificationsViewStyle;
  readonly section?: NotificationsViewStyle;
  readonly item?: NotificationsViewStyle;
  readonly unreadItem?: NotificationsViewStyle;
  readonly title?: NotificationsViewStyle;
  readonly body?: NotificationsViewStyle;
  readonly meta?: NotificationsViewStyle;
  readonly row?: NotificationsViewStyle;
  readonly action?: NotificationsViewStyle;
  readonly actionText?: NotificationsViewStyle;
  readonly empty?: NotificationsViewStyle;
  readonly error?: NotificationsViewStyle;
}

/** Everything the view renders. All data is already scoped and rendered by the client/producer. */
export interface NotificationsInboxViewProps {
  readonly inbox: ListPage<InboxItem>;
  readonly preferences: NotificationPreferences;
  readonly onMarkRead?: (itemId: string) => void;
  readonly onLoadMore?: () => void;
  readonly onSavePreferences?: (value: NotificationPreferencesValue) => void;
  readonly pending?: boolean;
  readonly errorMessage?: string | null;
  readonly theme?: NotificationsViewTheme;
  readonly styles?: NotificationsViewStyles;
}

type ResolvedStyles = Required<NotificationsViewStyles>;
type StyleProperty = 'backgroundColor' | 'color' | 'borderColor';

const DEFAULT_STYLES: ResolvedStyles = StyleSheet.create<ResolvedStyles>({
  container: { flex: 1, padding: 16, gap: 8 },
  content: { gap: 8 },
  header: { fontSize: 20, fontWeight: '600' },
  section: { marginTop: 16, gap: 8 },
  item: { borderWidth: 1, borderColor: '#d4d4d8', borderRadius: 8, padding: 12, gap: 4 },
  unreadItem: { borderWidth: 2 },
  title: { fontSize: 16, fontWeight: '600' },
  body: { fontSize: 14 },
  meta: { fontSize: 12, opacity: 0.7 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  action: { alignSelf: 'flex-start', paddingVertical: 6, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: '#d4d4d8' },
  actionText: { fontSize: 14, fontWeight: '500' },
  empty: { fontSize: 14, opacity: 0.7 },
  error: { fontSize: 14, color: '#b91c1c' },
});

/** A host color as a style, or nothing. Keeping the branch here keeps the view's own low. */
function themedStyle({ color, property }: { color: string | undefined; property: StyleProperty }): NotificationsViewStyle | null {
  return color === undefined ? null : { [property]: color };
}

function style({ overrides, key }: {
  overrides: NotificationsViewStyles | undefined;
  key: keyof NotificationsViewStyles;
}): NotificationsViewStyle {
  return overrides?.[key] ?? DEFAULT_STYLES[key];
}

/** Explicit per-key resolution keeps host overrides complete without a partial-style merge. */
function resolveStyles(overrides: NotificationsViewStyles | undefined): ResolvedStyles {
  return {
    container: style({ overrides, key: 'container' }),
    content: style({ overrides, key: 'content' }),
    header: style({ overrides, key: 'header' }),
    section: style({ overrides, key: 'section' }),
    item: style({ overrides, key: 'item' }),
    unreadItem: style({ overrides, key: 'unreadItem' }),
    title: style({ overrides, key: 'title' }),
    body: style({ overrides, key: 'body' }),
    meta: style({ overrides, key: 'meta' }),
    row: style({ overrides, key: 'row' }),
    action: style({ overrides, key: 'action' }),
    actionText: style({ overrides, key: 'actionText' }),
    empty: style({ overrides, key: 'empty' }),
    error: style({ overrides, key: 'error' }),
  };
}

interface InboxRowProps {
  readonly item: InboxItem;
  readonly pending: boolean;
  readonly onMarkRead: ((itemId: string) => void) | undefined;
  readonly styles: ResolvedStyles;
  readonly theme: NotificationsViewTheme;
}

function InboxRow({ item, pending, onMarkRead, styles, theme }: InboxRowProps): ReactElement {
  const unread = item.readAt === null;
  const accent: NotificationsViewStyle | null = unread ? themedStyle({ color: theme.accentColor, property: 'borderColor' }) : null;
  const muted = themedStyle({ color: theme.mutedTextColor, property: 'color' });
  return (
    <View style={[styles.item, unread ? styles.unreadItem : null, accent]} testID={`notification-${item.itemId}`}>
      <Text style={styles.title}>{item.title}</Text>
      <Text style={styles.body}>{item.body}</Text>
      <Text style={[styles.meta, muted]}>{`${item.category} · ${unread ? 'unread' : 'read'}`}</Text>
      {unread && onMarkRead !== undefined ? (
        <Pressable accessibilityRole="button" accessibilityState={{ disabled: pending }} disabled={pending}
          onPress={() => onMarkRead(item.itemId)} style={styles.action}>
          <Text style={styles.actionText}>Mark read</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

interface PreferenceRowProps {
  readonly label: string;
  readonly value: boolean;
  readonly pending: boolean;
  readonly onChange: ((value: boolean) => void) | undefined;
  readonly styles: ResolvedStyles;
}

function PreferenceRow({ label, value, pending, onChange, styles }: PreferenceRowProps): ReactElement {
  return (
    <View style={styles.row}>
      <Text>{label}</Text>
      <Switch accessibilityLabel={label} value={value} disabled={pending || onChange === undefined} onValueChange={onChange} testID={`notification-preference-${label.toLowerCase()}`} />
    </View>
  );
}

function errorRow({ message, styles }: { message: string | null | undefined; styles: ResolvedStyles }): ReactElement | null {
  if (message === undefined || message === null) return null;
  return <Text style={styles.error} accessibilityRole="alert">{message}</Text>;
}

function emptyState({ inbox, visible, styles }: {
  inbox: ListPage<InboxItem>; visible: readonly InboxItem[]; styles: ResolvedStyles;
}): ReactElement | null {
  if (visible.length > 0) return null;
  if (inbox.nextCursor !== null) {
    return <Text style={styles.empty}>No notifications to show on this page.</Text>;
  }
  return <Text style={styles.empty}>{inbox.items.length === 0 ? 'No notifications yet.' : 'No unread notifications.'}</Text>;
}

function loadMoreButton({ nextCursor, onLoadMore, pending, styles }: {
  nextCursor: string | null; onLoadMore: (() => void) | undefined; pending: boolean; styles: ResolvedStyles;
}): ReactElement | null {
  if (nextCursor === null || onLoadMore === undefined) return null;
  return (
    <Pressable accessibilityRole="button" disabled={pending} onPress={onLoadMore} style={styles.action}>
      <Text style={styles.actionText}>{pending ? 'Loading…' : 'Load more'}</Text>
    </Pressable>
  );
}

function unreadOnlyChange({ save, preferences }: {
  save: ((value: NotificationPreferencesValue) => void) | undefined;
  preferences: NotificationPreferences;
}): ((value: boolean) => void) | undefined {
  if (save === undefined) return undefined;
  return value => save({ inbox: { ...preferences.inbox, unreadOnly: value } });
}

/**
 * Renders one inbox page and the member's persisted in-app preference.
 *
 * @example
 * <NotificationsInboxView
 *   inbox={page}
 *   preferences={preferences}
 *   onMarkRead={itemId => void client.markRead({ itemId })}
 *   onSavePreferences={value => void client.setPreferences({ value, expectedRevision: preferences.revision })}
 * />
 * @complexity O(items on this page).
 */
export function NotificationsInboxView(required: NotificationsInboxViewProps): ReactElement {
  const styles = resolveStyles(required.styles);
  const theme = required.theme ?? {};
  const pending = required.pending ?? false;
  const visible = visibleInboxItems({ page: required.inbox, preferences: required.preferences });
  return (
    <ScrollView style={[styles.container, themedStyle({ color: theme.backgroundColor, property: 'backgroundColor' })]}
      contentContainerStyle={styles.content} testID="notifications-inbox">
      <Text style={styles.header}>Notifications</Text>
      {errorRow({ message: required.errorMessage, styles })}
      {emptyState({ inbox: required.inbox, visible, styles })}
      {visible.map(item => (
        <InboxRow key={item.itemId} item={item} pending={pending} onMarkRead={required.onMarkRead} styles={styles} theme={theme} />
      ))}
      {loadMoreButton({ nextCursor: required.inbox.nextCursor, onLoadMore: required.onLoadMore, pending, styles })}
      <View style={styles.section}>
        <Text style={styles.header}>Preferences</Text>
        <PreferenceRow label="Unread only" value={required.preferences.inbox.unreadOnly} pending={pending} styles={styles}
          onChange={unreadOnlyChange({ save: required.onSavePreferences, preferences: required.preferences })} />
        <Text style={[styles.meta, themedStyle({ color: theme.mutedTextColor, property: 'color' })]}>{`revision ${required.preferences.revision}`}</Text>
      </View>
    </ScrollView>
  );
}
