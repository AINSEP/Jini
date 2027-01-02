import { expect, it } from 'vitest';
import { isSafeLinkHref } from '../index.js';

it.each(['https://a.b', 'HTTP://a.b', 'mailto:a@b.c', '/path', '/', '#part'])('allows %s', href => {
  expect(isSafeLinkHref({ href })).toBe(true);
});
it.each(['//host', '/\\host', '/\t/host', 'javascript:x', 'data:text/html,x', '', 'page', ' https://a.b'])('refuses %j', href => {
  expect([isSafeLinkHref({ href }), isSafeLinkHref({ href }, { relative: true })]).toEqual([false, false]);
});
it.each(['./a', '../a'])('allows %s only when asked', href => {
  expect([isSafeLinkHref({ href }), isSafeLinkHref({ href }, { relative: true })]).toEqual([false, true]);
});
