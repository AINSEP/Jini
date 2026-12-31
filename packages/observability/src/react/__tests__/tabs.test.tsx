// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TabRow } from '../tabs.js';

afterEach(cleanup);

const items = [{ id: 'one', label: 'One' }, { id: 'two', label: 'Two' }];
const tab = (name: string) => screen.getByRole('tab', { name });
const clicked = (name: string) => tab(name).hasAttribute('data-pointer');

it('marks a tab picked with a pointer, so that no focus box is drawn on it, until the keyboard moves', () => {
  const onSelect = vi.fn();
  render(<TabRow items={items} selected="one" label="Views" idPrefix="views" panelId="panel" onSelect={onSelect} />);

  fireEvent.click(tab('One'), { detail: 1 });
  expect(clicked('One')).toBe(true);
  fireEvent.keyDown(tab('One'), { key: 'Shift' });
  expect(clicked('One')).toBe(true);
  fireEvent.keyDown(tab('One'), { key: 'ArrowRight' });
  expect(clicked('One')).toBe(false);
  expect(document.activeElement).toBe(tab('Two'));
  expect(clicked('Two')).toBe(false);

  fireEvent.click(tab('Two'), { detail: 1 });
  fireEvent.blur(tab('Two'));
  expect(clicked('Two')).toBe(false);

  fireEvent.click(tab('One'), { detail: 0 });
  expect(clicked('One')).toBe(false);
  expect(onSelect.mock.calls).toEqual([['one'], ['two'], ['two'], ['one']]);
});
