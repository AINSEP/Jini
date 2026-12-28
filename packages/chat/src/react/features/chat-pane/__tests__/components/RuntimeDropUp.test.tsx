import { useRuntimeDropUp } from '../../hooks/useRuntimeDropUp.hooks.js';
import { useInfoTip } from '@jini-ai/ui';
import userEvent from "@testing-library/user-event";
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RuntimeDropUp, type RuntimeDropUpProps } from '../../components/RuntimeDropUp.js';

const props: RuntimeDropUpProps = {
  label: 'Model',
  valueLabel: 'GPT-5.6-Terra',
  triggerLabel: '5.6 Terra',
  value: 'terra',
  options: [{ id: 'terra', label: 'GPT-5.6-Terra' }],
  onSelect: () => {},
  width: 260,
};

const bubble = () => document.body.querySelector('.jini-ui-info-tip-bubble');

function rect(top: number): DOMRect {
  return { top, bottom: top + 20, left: 400, right: 460, width: 60, height: 20, x: 400, y: top, toJSON: () => ({}) };
}

describe('RuntimeDropUp tooltip bubble', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('places the full-name bubble above a trigger that has room above it', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect(400));
    render(<RuntimeDropUp {...props} />);
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'Model: GPT-5.6-Terra' }));
    expect(bubble()).toHaveTextContent('GPT-5.6-Terra');
    expect(bubble()).toHaveAttribute('class', 'jini-ui-info-tip-bubble');
  });

  it('flips the bubble below a trigger at the very top of the viewport', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect(0));
    render(<RuntimeDropUp {...props} />);
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'Model: GPT-5.6-Terra' }));
    expect(bubble()).toHaveAttribute('class', 'jini-ui-info-tip-bubble jini-ui-info-tip-bubble-below');
  });
});

// Demo practice run (2026-11-02): Escape did not close the model picker. The menu used to close only
// from a `document` listener, which never fires when anything between the menu and the document
// stops the keydown. The menu and its trigger now close on Escape themselves.
describe('RuntimeDropUp Escape', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(['menu item', 'trigger'])('closes from the focused %s even when an ancestor stops the keydown', (from) => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect(400));
    render(
      <div onKeyDown={(event) => event.stopPropagation()}>
        <RuntimeDropUp {...props} />
      </div>,
    );
    const trigger = screen.getByRole('button', { name: 'Model: GPT-5.6-Terra' });
    fireEvent.click(trigger);
    expect(screen.getByRole('menu', { name: 'Model' })).toBeInTheDocument();
    const target = from === 'trigger' ? trigger : screen.getByRole('menuitemradio', { name: 'GPT-5.6-Terra' });
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    fireEvent(target, escape);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    // Consumed, so a host's own Escape (the admin dock closing) leaves it to the menu.
    expect(escape.defaultPrevented).toBe(true);
    expect(trigger).toHaveFocus();
  });
});


it('uses the injected menu and tooltip controllers independently', () => {
  const show = vi.fn(), hide = vi.fn(), onSelect = vi.fn();
  const useRuntimeDropUpHook: typeof useRuntimeDropUp = (required) => ({
    ...useRuntimeDropUp(required), open: true, position: { left: 5, bottom: 10 },
  });
  const useInfoTipHook: typeof useInfoTip = (required, optional) => ({ ...useInfoTip(required, optional), open: true, show, hide });
  const view = render(<RuntimeDropUp {...props} onSelect={onSelect} useAgentHandleHook={() => 'injected-model'}
    useRuntimeDropUpHook={useRuntimeDropUpHook} useInfoTipHook={useInfoTipHook} />);
  expect(screen.getByRole('menu', { name: 'Model' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Model: GPT-5.6-Terra' })).toHaveAttribute('data-agent-element', 'injected-model');
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'GPT-5.6-Terra' }));
  expect(onSelect).toHaveBeenCalledWith('terra');
  expect(bubble()).toBeNull();
  const closed: typeof useRuntimeDropUp = (required) => ({ ...useRuntimeDropUp(required), open: false });
  view.rerender(<RuntimeDropUp {...props} useAgentHandleHook={() => 'injected-model'} useRuntimeDropUpHook={closed} useInfoTipHook={useInfoTipHook} />);
  expect(bubble()).toHaveTextContent('GPT-5.6-Terra');
  fireEvent.mouseEnter(screen.getByRole('button', { name: 'Model: GPT-5.6-Terra' }));
  expect(show).toHaveBeenCalledOnce();
  fireEvent.keyDown(screen.getByRole('button', { name: 'Model: GPT-5.6-Terra' }), { key: 'Escape' });
  expect(hide).toHaveBeenCalledOnce();
});

it('focuses the first choice when the model is unset, then accepts a different choice by keyboard', async () => {
  const user = userEvent.setup();
  const onSelect = vi.fn();
  render(<RuntimeDropUp {...props} value="" valueLabel="Default" options={[
    { id: 'terra', label: 'Terra' }, { id: 'sol', label: 'Sol' },
  ]} onSelect={onSelect} />);
  const trigger = screen.getByRole('button', { name: 'Model: Default' });
  trigger.focus();
  await user.keyboard('{ArrowDown}');
  expect(screen.getByRole('menuitemradio', { name: 'Terra' })).toHaveFocus();
  await user.keyboard('{ArrowDown}');
  expect(screen.getByRole('menuitemradio', { name: 'Sol' })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(onSelect.mock.calls).toEqual([['sol']]);
  expect(screen.queryByRole('menu')).toBeNull();
  expect(trigger).toHaveFocus();
});

it('supports a missing selection even when an option has an empty id', async () => {
  const user = userEvent.setup();
  const onSelect = vi.fn();
  render(<RuntimeDropUp {...props} label="Reasoning" value={undefined} valueLabel="Default"
    options={[{ id: '', label: 'Provider choice' }, { id: 'high', label: 'High' }]} onSelect={onSelect} />);
  const trigger = screen.getByRole('button', { name: 'Reasoning: Default' });
  await user.click(trigger);
  const first = screen.getByRole('menuitemradio', { name: 'Provider choice' });
  expect(first).toHaveAttribute('aria-checked', 'false');
  expect(first).toHaveFocus();
  await user.keyboard('{ArrowDown}{Enter}');
  expect(onSelect.mock.calls).toEqual([['high']]);
  expect(trigger).toHaveFocus();
});

describe('RuntimeDropUp footer', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('Tab from a choice reaches the host control and keeps the menu open', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect(400));
    render(<RuntimeDropUp {...props} footer={<button type="button">Model settings</button>} />);
    fireEvent.click(screen.getByRole('button', { name: 'Model: GPT-5.6-Terra' }));
    fireEvent.keyDown(screen.getByRole('menuitemradio', { name: 'GPT-5.6-Terra' }), { key: 'Tab' });
    expect(screen.getByRole('button', { name: 'Model settings' })).toHaveFocus();
    expect(screen.getByRole('menu', { name: 'Model' })).toBeInTheDocument();
  });
});

describe('RuntimeDropUp Tab', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('returns focus to the trigger without consuming the key, so the page tabs on from there', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect(400));
    render(<RuntimeDropUp {...props} />);
    const trigger = screen.getByRole('button', { name: 'Model: GPT-5.6-Terra' });
    fireEvent.click(trigger);
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    fireEvent(screen.getByRole('menuitemradio', { name: 'GPT-5.6-Terra' }), tab);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(tab.defaultPrevented).toBe(false);
    expect(trigger).toHaveFocus();
  });
});
