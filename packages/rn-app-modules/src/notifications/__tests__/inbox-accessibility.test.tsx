import type { PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { DEFAULT_NOTIFICATION_PREFERENCES } from '../core/index.js';
import { NotificationsInboxView } from '../index.js';

vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: object) => styles },
  ScrollView: ({ children }: PropsWithChildren) => <main>{children}</main>,
  View: ({ children }: PropsWithChildren) => <div>{children}</div>,
  Text: ({ children }: PropsWithChildren) => <span>{children}</span>,
  Pressable: ({ children }: PropsWithChildren) => <button type="button">{children}</button>,
  Switch: ({ accessibilityLabel, value }: { accessibilityLabel?: string; value: boolean }) => (
    <input type="checkbox" role="switch" aria-label={accessibilityLabel} checked={value} readOnly />
  ),
}));

it('passes the unread preference name to the native switch', () => {
  const html = renderToStaticMarkup(
    <NotificationsInboxView
      inbox={{ items: [], nextCursor: null }}
      preferences={DEFAULT_NOTIFICATION_PREFERENCES}
    />,
  );

  expect(html).toContain('role="switch" aria-label="Unread only"');
});
