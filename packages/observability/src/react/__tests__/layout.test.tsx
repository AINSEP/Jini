// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { timingColumns } from '../columns.js';
import { TabRow } from '../tabs.js';

const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../styles.css'), 'utf8');
const items = [{ id: 'a', label: 'First' }, { id: 'b', label: 'Middle' }, { id: 'c', label: 'Last' }];

afterEach(() => {
  cleanup();
  document.head.replaceChildren();
});

it('lets a timing table put away every figure but the name and the slow time', () => {
  const columns = timingColumns({ translate: key => key, locale: 'en' }, { name: 'Route', count: 'Requests' });
  const kept = columns.filter(column => column.dropOrder === undefined).map(column => column.label);

  expect(kept).toEqual(['Route', 'Requests', 'Failed', 'Slow']);
});

describe('tab rows', () => {
  /** The stylesheet, after a host's global theme that keeps every tab list on one line. */
  function renderRow(second: boolean) {
    const style = document.createElement('style');
    style.textContent = `[role='tablist'] { flex-wrap: nowrap; }\n${css}`;
    document.head.appendChild(style);
    const row = <TabRow second={second} items={items} selected="b" label="Views" idPrefix="tab" panelId="panel" onSelect={() => {}} />;
    render(<div className="jini-obs">{second ? row : <div className="jini-obs-bar-row">{row}</div>}</div>);
    return getComputedStyle(screen.getByRole('tablist'));
  }

  it('keeps the selected tab visible without moving the row', () => {
    // jsdom lays nothing out, so the scroll position is a plain field here.
    const style = renderRow(false);
    const row = screen.getByRole('tablist');
    expect(screen.getByRole('tab', { selected: true })).toBe(screen.getByRole('tab', { name: 'Middle' }));
    expect(style.flexWrap).toBe('wrap');
    expect(style.overflow).toBe('visible');
    expect(row.scrollLeft).toBe(0);
  });

  it.each([['main', false], ['second', true]])('wraps the %s row instead of scrolling it, so no tab is cut off', (_name, second) => {
    const style = renderRow(second);

    expect(style.flexWrap).toBe('wrap');
    expect(style.overflow).toBe('visible');
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['First', 'Middle', 'Last']);
  });

  it('leaves the same room below the main divider for whatever follows', () => {
    renderRow(false);

    expect(getComputedStyle(screen.getByRole('tablist').parentElement!).marginBlockEnd).toBe('1rem');
  });

  it('adds no room of its own above the second row', () => {
    expect(renderRow(true).marginTop).toBe('0px');
  });

  it.each([['Home', 'a', 'First'], ['End', 'c', 'Last'], ['ArrowLeft', 'a', 'First'], ['ArrowRight', 'c', 'Last']])(
    'moves with %s, choosing and focusing the tab',
    (key, id, label) => {
      const onSelect = vi.fn();
      render(<TabRow items={items} selected="b" label="Views" idPrefix="tab" panelId="panel" onSelect={onSelect} />);

      fireEvent.keyDown(screen.getByRole('tab', { name: 'Middle' }), { key });

      expect(onSelect).toHaveBeenCalledExactlyOnceWith(id);
      expect(document.activeElement).toBe(screen.getByRole('tab', { name: label }));
    },
  );
});
