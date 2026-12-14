import { describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';

// `react-native` is an optional host peer that is absent in this workspace. The factory supplies
// only the host primitives the view touches; StyleSheet.create is identity, so the view's real
// style objects flow through unchanged. No view logic is mocked.
vi.mock('react-native', () => {
  function host() {
    return () => null;
  }
  return {
    View: host(),
    Text: host(),
    ScrollView: host(),
    Pressable: host(),
    Switch: host(),
    StyleSheet: { create: <T extends object>(styles: T): T => styles },
  };
});

import { Pressable } from 'react-native';
import { NotificationsInboxView } from '../index.js';
import type { NotificationsInboxViewProps } from '../index.js';

interface PressableProps {
  readonly accessibilityRole?: string;
  readonly disabled?: boolean;
  readonly onPress?: () => void;
}

function isElement(node: ReactNode): node is ReactElement {
  return node !== null && typeof node === 'object' && 'type' in node && 'props' in node;
}

/** Walks the returned element tree; this is not a native render, nothing is mounted. */
function elementsIn(node: ReactNode, found: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) {
    for (const child of node) elementsIn(child, found);
    return found;
  }
  if (!isElement(node)) return found;
  found.push(node);
  elementsIn((node.props as { children?: ReactNode }).children, found);
  return found;
}

function textContent(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(child => textContent(child)).join('');
  if (isElement(node)) return textContent((node.props as { children?: ReactNode }).children);
  return '';
}

function pressablesOf(view: ReactElement): ReactElement[] {
  return elementsIn(view).filter(element => element.type === Pressable);
}

function renderView(overrides: Partial<NotificationsInboxViewProps> = {}): ReactElement {
  return NotificationsInboxView({
    inbox: { items: [], nextCursor: null },
    preferences: { revision: 0, inbox: { unreadOnly: false } },
    ...overrides,
  });
}

describe('notifications inbox pagination', () => {
  // With no items and no mark-read callback, the only possible Pressable is the pagination control.
  it('renders no pagination control without a next cursor, even when a callback is bound', () => {
    const view = renderView({ inbox: { items: [], nextCursor: null }, onLoadMore: vi.fn() });
    expect(pressablesOf(view)).toEqual([]);
  });

  it('renders no pagination control when a next cursor exists but no callback is bound', () => {
    const view = renderView({ inbox: { items: [], nextCursor: 'cursor-2' } });
    expect(pressablesOf(view)).toEqual([]);
  });

  it('renders an enabled button with its role and label that calls the callback exactly once', () => {
    const onLoadMore = vi.fn();
    const view = renderView({ inbox: { items: [], nextCursor: 'cursor-2' }, onLoadMore });
    const [button, ...rest] = pressablesOf(view);
    expect(rest).toEqual([]);
    expect(button).toBeDefined();
    const props = button!.props as PressableProps;
    expect(props.accessibilityRole).toBe('button');
    expect(textContent(button!)).toBe('Load more');
    expect(props.disabled).toBe(false);
    expect(onLoadMore).not.toHaveBeenCalled();
    props.onPress?.();
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it('renders a disabled Loading… button while pending, and never presses it', () => {
    const onLoadMore = vi.fn();
    const view = renderView({ inbox: { items: [], nextCursor: 'cursor-2' }, onLoadMore, pending: true });
    const [button] = pressablesOf(view);
    expect(button).toBeDefined();
    expect((button!.props as PressableProps).accessibilityRole).toBe('button');
    expect(textContent(button!)).toBe('Loading…');
    expect((button!.props as PressableProps).disabled).toBe(true);
    // A disabled control is not pressed: the callback must not be invoked while a page is pending.
    expect(onLoadMore).not.toHaveBeenCalled();
  });
});
