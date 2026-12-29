import { readFileSync } from 'node:fs';
import { createElement as h } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Button, IconButton, Menu, Tooltip } from '../index.js';

afterEach(cleanup);

it('pairs each native Button variant with distinct rules in the published stylesheet', () => {
  render(h('div', null,
    h(Button, { variant: 'primary', children: 'Save' }),
    h(Button, { variant: 'secondary', children: 'Cancel' }),
    h(Button, { variant: 'ghost', children: 'More' }),
  ));

  const style = document.createElement('style');
  style.textContent = readFileSync('src/react/native/styles.css', 'utf8');
  document.head.append(style);
  try {
    const rules = Array.from(style.sheet!.cssRules) as CSSStyleRule[];
    const save = screen.getByRole('button', { name: 'Save' });
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const more = screen.getByRole('button', { name: 'More' });
    const ruleFor = (button: HTMLElement) => rules.find((rule) => button.matches(rule.selectorText))?.style;

    expect(save.className).toBe('jini-btn jini-btn-primary');
    expect(cancel.className).toBe('jini-btn jini-btn-secondary');
    expect(more.className).toBe('jini-btn jini-btn-ghost');
    expect(ruleFor(save)?.getPropertyValue('background')).toBe('var(--jini-accent, #363636)');
    expect(ruleFor(cancel)?.getPropertyValue('border')).toBe('1px solid var(--jini-border-strong, currentColor)');
    expect(ruleFor(more)?.getPropertyValue('background')).toBe('transparent');
    expect(ruleFor(more)?.getPropertyValue('border')).toBe('1px solid transparent');
    expect(rules.find((rule) => rule.selectorText === '.jini-btn.jini-btn-ghost:hover:not(:disabled)')
      ?.style.getPropertyValue('background')).toContain('var(--jini-bg-subtle,');
    expect(rules.find((rule) => rule.selectorText === '.jini-btn:disabled')?.style.getPropertyValue('opacity')).toBe('0.5');
  } finally {
    style.remove();
  }
});

it('gives a kit button a default box that any host or screen rule can override', () => {
  // Matched as text: jsdom cannot parse cascade layers. Lowest layer plus `:where` makes this a default.
  expect(readFileSync('src/react/native/styles.css', 'utf8')).toContain("@import './button-box.css';");
  const css = readFileSync('src/react/native/button-box.css', 'utf8');
  const box = /@layer host-base\.jini-kit \{\s*:where\(\.jini-btn\) \{([^}]*)\}/.exec(css)?.[1] ?? '';

  expect(box).toContain('padding: var(--jini-space-2, .5rem) var(--jini-space-3, .75rem);');
  expect(box).toContain('border-radius: var(--jini-radius-sm, 6px);');
  // A display value from an author stylesheet would beat the browser's [hidden] rule.
  expect(box).not.toContain('display');
});

it('gives an IconButton the ghost look unless a variant is named', () => {
  render(h('div', null,
    h(IconButton, { label: 'Inspect' }),
    h(IconButton, { label: 'Delete', variant: 'danger' }),
  ));

  expect(screen.getByRole('button', { name: 'Inspect' }).className).toBe('jini-btn jini-btn-ghost');
  expect(screen.getByRole('button', { name: 'Delete' }).className).toBe('jini-btn jini-btn-danger');
});

it('places only its own tooltip bubble, not a trigger that carries the shared tooltip class', () => {
  render(h('div', null,
    h('button', { className: 'jini-tooltip', 'data-tooltip': 'Refresh' }, 'Reload'),
    h(Tooltip, { content: 'More information', children: 'Info', attrs: { 'data-agent-element': 'info' } }),
  ));
  fireEvent.focus(document.querySelector('[data-agent-element="info"]')!);
  const css = readFileSync('src/react/native/styles.css', 'utf8');
  const selector = /(:where\(\.jini-tooltip[^{]*\)) \{\s*position: absolute/.exec(css)?.[1] ?? '';

  expect(screen.getByRole('tooltip').matches(selector)).toBe(true);
  expect(screen.getByRole('button', { name: 'Reload' }).matches(selector)).toBe(false);
});

it('clears generic button chrome on the ghost icon and row menu triggers', () => {
  render(h('div', null,
    h(IconButton, { label: 'Inspect', attrs: { 'data-jini-part': 'custom.inspect' } }),
    h(Menu, { label: 'Row actions', items: [], attrs: { 'data-jini-part': 'custom.row-menu' } }),
  ));
  const style = document.createElement('style');
  style.textContent = readFileSync('src/react/native/styles.css', 'utf8');
  document.head.append(style);
  try {
    const rules = Array.from(style.sheet!.cssRules) as CSSStyleRule[];
    for (const name of ['Inspect', 'Row actions']) {
      const button = screen.getByRole('button', { name });
      const reset = rules.find(rule => rule.selectorText?.startsWith('button.')
        && button.matches(rule.selectorText) && rule.style.getPropertyValue('appearance') === 'none');
      expect(reset?.style.getPropertyValue('background')).toBe('transparent');
      expect(reset?.style.getPropertyValue('border')).toBe('0');
      expect(reset?.style.getPropertyValue('box-shadow')).toBe('none');
      button.hidden = true;
      expect(button.matches(reset!.selectorText)).toBe(false);
      expect(getComputedStyle(button).display).toBe('none');
    }
  } finally {
    style.remove();
  }
});
