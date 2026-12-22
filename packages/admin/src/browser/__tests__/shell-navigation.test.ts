// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { BEFORE_LINK_NAVIGATION_EVENT } from '../navigation.js';
import { createAdminShellNavigation } from '../shell-navigation.js';

it('uses opt-in hash routes with query, history notifications and dirty-link protection', () => {
  window.history.replaceState(null, '', '/console/#/records/r1?tab=history');
  const port = createAdminShellNavigation({ location: window.location, window, document, mode: 'hash' });
  const base = '/console';
  expect(port.readRoute({ base })).toBe('/records/r1?tab=history');
  const onChange = vi.fn();
  const unsubscribe = port.subscribe({ base, onChange });
  const uninstall = port.installLinkInterceptor({ base });
  const anchor = document.createElement('a');
  anchor.setAttribute('href', port.href!({ base, routePath: '/records?tab=all' }));
  document.body.append(anchor);
  const click = () => anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  const block = (event: Event) => event.preventDefault();
  window.addEventListener(BEFORE_LINK_NAVIGATION_EVENT, block, { once: true });
  expect(click()).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
  expect(click()).toBe(false);
  expect(window.location.pathname + window.location.hash).toBe('/console/#/records?tab=all');
  expect(onChange).toHaveBeenCalledTimes(1);
  click();
  expect(onChange).toHaveBeenCalledTimes(1);
  window.history.replaceState(null, '', '/console/#/other');
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  expect(onChange).toHaveBeenCalledTimes(2);
  expect(port.readRoute({ base })).toBe('/other');
  unsubscribe();
  uninstall();
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
  document.body.innerHTML = '';
});

it('reads a base-stripped snapshot including query and excluding fragment', () => {
  window.history.replaceState(null, '', '/console/records/r1?tab=history#heading');
  const port = createAdminShellNavigation({ location: window.location, window, document });
  expect(port.readRoute({ base: '/console' })).toBe('/records/r1?tab=history');
});

it('notifies for pushes and browser back/forward, then unsubscribes', () => {
  const port = createAdminShellNavigation({ location: window.location, window, document });
  const onChange = vi.fn();
  const unsubscribe = port.subscribe({ base: '/console', onChange });
  port.navigate({ base: '/console', routePath: '/records?sort=title' });
  expect(window.location.pathname).toBe('/console/records');
  expect(port.readRoute({ base: '/console' })).toBe('/records?sort=title');
  expect(onChange).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new PopStateEvent('popstate'));
  expect(onChange).toHaveBeenCalledTimes(2);
  unsubscribe();
  port.navigate({ base: '/console', routePath: '/other' }, { replace: true });
  expect(onChange).toHaveBeenCalledTimes(2);
});

it('intercepts only unmodified links within the explicit admin mount', () => {
  window.history.replaceState(null, '', '/console/');
  const port = createAdminShellNavigation({ location: window.location, window, document });
  const uninstall = port.installLinkInterceptor({ base: '/console' });
  const anchor = document.createElement('a');
  anchor.href = '/console/records?tab=history#heading';
  document.body.append(anchor);
  const modified = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
  anchor.dispatchEvent(modified);
  expect(modified.defaultPrevented).toBe(false);
  const plain = new MouseEvent('click', { bubbles: true, cancelable: true });
  anchor.dispatchEvent(plain);
  expect(plain.defaultPrevented).toBe(true);
  expect(window.location.pathname + window.location.search + window.location.hash).toBe('/console/records?tab=history#heading');
  uninstall();
  const after = new MouseEvent('click', { bubbles: true, cancelable: true });
  anchor.dispatchEvent(after);
  expect(after.defaultPrevented).toBe(false);
});

it('keeps history state on replace and notifies after an outside replaceState', () => {
  window.history.replaceState(null, '', '/console/#/a');
  const port = createAdminShellNavigation({ location: window.location, window, document, mode: 'hash' });
  const onChange = vi.fn();
  const unsubscribe = port.subscribe({ base: '/console', onChange });
  window.history.replaceState({ scroll: 4 }, '', '/console/#/b');
  port.navigate({ base: '/console', routePath: '/a' }, { replace: true });
  expect(window.history.state).toEqual({ scroll: 4 });
  expect(onChange).toHaveBeenCalledTimes(1);
  unsubscribe();
});
