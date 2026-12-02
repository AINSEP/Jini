// @vitest-environment jsdom
import { useState } from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '../../../__tests__/ui-kit-render-support.js';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  computeCustomSelectMenuPosition,
  CustomSelect,
  CustomSelectOptionButton,
  CUSTOM_SELECT_MAX_MENU_HEIGHT,
  CUSTOM_SELECT_MIN_MENU_HEIGHT,
  flattenCustomSelectOptions,
  isCustomSelectGroup,
  isCustomSelectEventInside,
  nextCustomSelectActiveValue,
  reconcileCustomSelectActiveValue,
  resolveInitialCustomSelectActiveValue,
  resolveCustomSelectOriginTheme,
  useCustomSelect,
  type CustomSelectOption,
  type CustomSelectItem,
} from '../../components/CustomSelect.js';
import { isSelectEventInside, useSelectPopover } from '../../components/select-popover.js';

const OPTIONS = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
  { value: 'c', label: 'Gamma', disabled: true },
];

const OPTIONS3 = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
  { value: 'c', label: 'Gamma' },
];

const ALL_DISABLED = [
  { value: 'a', label: 'Alpha', disabled: true },
  { value: 'b', label: 'Beta', disabled: true },
];

const optionButton = (label: string) =>
  screen.getAllByRole('option').find((button) => button.textContent?.includes(label))!;

describe('CustomSelect', () => {
  it('shows the selected option label on the trigger', () => {
    render(<CustomSelect value="b" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    expect(screen.getByRole('combobox').textContent).toContain('Beta');
  });

  it('opens the listbox and calls onChange when an option is clicked', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<CustomSelect value="a" options={OPTIONS} onChange={onChange} ariaLabel="Pick" portal={false} />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('listbox')).toBeTruthy();
    await user.click(screen.getByText('Beta'));
    expect(onChange).toHaveBeenCalledWith('b');
  });

  it('does not select a disabled option', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<CustomSelect value="a" options={OPTIONS} onChange={onChange} ariaLabel="Pick" portal={false} />);
    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByText('Gamma'));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('groups options under their group label', async () => {
    const user = userEvent.setup();
    const grouped = [{ label: 'Greek letters', options: OPTIONS.slice(0, 2) }];
    render(<CustomSelect value="a" options={grouped} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByText('Greek letters')).toBeTruthy();
  });

  it('closes on Escape without changing the value', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<CustomSelect value="a" options={OPTIONS} onChange={onChange} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    await user.click(trigger);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('falls back to the placeholder when the value matches no option', () => {
    render(
      <CustomSelect
        value="missing"
        options={OPTIONS}
        onChange={vi.fn()}
        ariaLabel="Pick"
        placeholder="Choose one"
        portal={false}
      />,
    );
    expect(screen.getByRole('combobox').textContent).toContain('Choose one');
  });

  it('falls back to the raw value when there is no match and no placeholder', () => {
    render(<CustomSelect value="mystery" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    expect(screen.getByRole('combobox').textContent).toContain('mystery');
  });

  it('renders custom class names and honors disabled/title/labelledBy props', () => {
    render(
      <CustomSelect
        value="a"
        options={OPTIONS}
        onChange={vi.fn()}
        ariaLabel="Pick"
        className="my-select"
        triggerClassName="my-trigger"
        menuClassName="my-menu"
        labelledBy="ext-label"
        title="Tooltip"
        disabled
        portal={false}
      />,
    );
    const trigger = screen.getByRole('combobox');
    expect(trigger.className).toContain('my-trigger');
    expect(trigger.getAttribute('title')).toBe('Tooltip');
    expect(trigger.getAttribute('aria-describedby')).toBe('ext-label');
    expect((trigger as HTMLButtonElement).disabled).toBe(true);
    expect(trigger.closest('.jini-select')?.className).toContain('my-select');
  });

  it('calls onFocus when the trigger is focused', () => {
    const onFocus = vi.fn();
    render(<CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" onFocus={onFocus} portal={false} />);
    fireEvent.focus(screen.getByRole('combobox'));
    expect(onFocus).toHaveBeenCalledTimes(1);
  });

  it('toggles the menu open and closed on click', async () => {
    const user = userEvent.setup();
    render(<CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    await user.click(trigger);
    expect(screen.getByRole('listbox')).toBeTruthy();
    await user.click(trigger);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('applies the custom menu class and the inline class when not portaled', async () => {
    const user = userEvent.setup();
    render(
      <CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" menuClassName="my-menu" portal={false} />,
    );
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('listbox').className).toContain('my-menu');
    expect(screen.getByRole('listbox').className).toContain('inline');
  });
});

describe('CustomSelect keyboard navigation', () => {
  const open = (trigger: HTMLElement) => act(() => { fireEvent.keyDown(trigger, { key: 'ArrowDown' }); });

  it('opens with ArrowDown when closed', () => {
    render(<CustomSelect value="a" options={OPTIONS3} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    open(trigger);
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('moves the active option down (ArrowDown) and wraps around', () => {
    render(<CustomSelect value="a" options={OPTIONS3} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    open(trigger); // active = a
    act(() => { fireEvent.keyDown(trigger, { key: 'ArrowDown' }); }); // -> b
    expect(optionButton('Beta').id).toBe(trigger.getAttribute('aria-activedescendant'));
    act(() => { fireEvent.keyDown(trigger, { key: 'ArrowDown' }); }); // -> c
    expect(optionButton('Gamma').id).toBe(trigger.getAttribute('aria-activedescendant'));
    act(() => { fireEvent.keyDown(trigger, { key: 'ArrowDown' }); }); // wrap -> a
    expect(optionButton('Alpha').id).toBe(trigger.getAttribute('aria-activedescendant'));
  });

  it('moves the active option up (ArrowUp) with wrap-around', () => {
    render(<CustomSelect value="a" options={OPTIONS3} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    open(trigger); // active = a
    act(() => { fireEvent.keyDown(trigger, { key: 'ArrowUp' }); }); // wrap up -> c
    expect(optionButton('Gamma').id).toBe(trigger.getAttribute('aria-activedescendant'));
  });

  it('opens with ArrowUp when closed', () => {
    render(<CustomSelect value="a" options={OPTIONS3} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    act(() => { fireEvent.keyDown(trigger, { key: 'ArrowUp' }); });
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('opens with Enter when closed', () => {
    render(<CustomSelect value="a" options={OPTIONS3} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    act(() => { fireEvent.keyDown(trigger, { key: 'Enter' }); });
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('chooses the active option on Enter when open', () => {
    const onChange = vi.fn();
    render(<CustomSelect value="a" options={OPTIONS3} onChange={onChange} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    open(trigger); // active = a
    act(() => { fireEvent.keyDown(trigger, { key: 'ArrowDown' }); }); // active = b
    act(() => { fireEvent.keyDown(trigger, { key: 'Enter' }); });
    expect(onChange).toHaveBeenCalledWith('b');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('chooses on Space when open', () => {
    const onChange = vi.fn();
    render(<CustomSelect value="a" options={OPTIONS3} onChange={onChange} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    open(trigger); // active = a
    act(() => { fireEvent.keyDown(trigger, { key: ' ' }); });
    expect(onChange).toHaveBeenCalledWith('a');
  });

  it('falls back to the current value when Enter is pressed with no active option', () => {
    const onChange = vi.fn();
    render(<CustomSelect value="a" options={ALL_DISABLED} onChange={onChange} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    open(trigger); // all disabled -> active = ''
    expect(trigger.getAttribute('aria-activedescendant')).toBeNull();
    act(() => { fireEvent.keyDown(trigger, { key: 'Enter' }); });
    // value 'a' is disabled, so choose() bails: no onChange, but the `activeValue || value` branch ran.
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not move the active option when every option is disabled', () => {
    render(<CustomSelect value="a" options={ALL_DISABLED} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    open(trigger);
    act(() => { fireEvent.keyDown(trigger, { key: 'ArrowDown' }); });
    expect(trigger.getAttribute('aria-activedescendant')).toBeNull();
  });

  it('ignores Escape when closed and ignores unrelated keys', () => {
    render(<CustomSelect value="a" options={OPTIONS3} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    act(() => { fireEvent.keyDown(trigger, { key: 'Escape' }); }); // closed + Escape -> no-op
    act(() => { fireEvent.keyDown(trigger, { key: 'a' }); }); // unrelated key -> no-op
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});

describe('CustomSelect Home/End navigation', () => {
  const open = (trigger: HTMLElement) => act(() => { fireEvent.keyDown(trigger, { key: 'ArrowDown' }); });

  it('moves the active option to the last enabled option on End', () => {
    render(<CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    open(trigger);
    act(() => { fireEvent.keyDown(trigger, { key: 'End' }); });
    expect(trigger.getAttribute('aria-activedescendant')).toBe(optionButton('Beta').id);
  });

  it('moves the active option to the first enabled option on Home', () => {
    render(<CustomSelect value="b" options={OPTIONS3} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    open(trigger);
    act(() => { fireEvent.keyDown(trigger, { key: 'Home' }); });
    expect(trigger.getAttribute('aria-activedescendant')).toBe(optionButton('Alpha').id);
  });

  it('clears the active option on Home when every option is disabled', () => {
    render(<CustomSelect value="a" options={ALL_DISABLED} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    open(trigger);
    act(() => { fireEvent.keyDown(trigger, { key: 'Home' }); });
    expect(trigger.hasAttribute('aria-activedescendant')).toBe(false);
  });
});

describe('CustomSelect menu rows and geometry', () => {
  it('renders every option of a group inside that group, and flat items beside it', async () => {
    const user = userEvent.setup();
    const items = [{ label: 'Greek letters', options: OPTIONS3.slice(0, 2) }, { value: 'z', label: 'Zed' }];
    render(<CustomSelect value="a" options={items} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    await user.click(screen.getByRole('combobox'));
    const group = screen.getByText('Greek letters').closest('.jini-select-group')!;
    expect(Array.from(group.querySelectorAll('[role=option]'), (option) => option.textContent)).toEqual(['Alpha', 'Beta']);
    expect(optionButton('Zed').closest('.jini-select-group')).toBeNull();
  });

  it('positions a portalled menu with the measured trigger geometry', async () => {
    const user = userEvent.setup();
    render(<CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" />);
    const trigger = screen.getByRole('combobox');
    await user.click(trigger);
    const expected = computeCustomSelectMenuPosition(trigger.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight });
    const { style } = screen.getByRole('listbox');
    expect([style.top, style.left, style.width, style.maxHeight]).toEqual(
      [`${expected.top}px`, `${expected.left}px`, `${expected.width}px`, `${expected.maxHeight}px`],
    );
  });

  it('leaves an inline menu without inline geometry', async () => {
    const user = userEvent.setup();
    render(<CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('listbox').hasAttribute('style')).toBe(false);
  });
});

describe('resolveCustomSelectOriginTheme attribute edge cases', () => {
  function originTheme(attributes: Record<string, string>) {
    const trigger = document.createElement('button');
    for (const [name, value] of Object.entries(attributes)) trigger.setAttribute(name, value);
    return resolveCustomSelectOriginTheme({ trigger });
  }

  it('maps a legacy light/dark theme to the scheme too', () => {
    expect(originTheme({ 'data-theme': 'dark' })).toEqual({ 'data-color-scheme': 'dark', 'data-theme': 'dark' });
  });

  it('mirrors a canonical scheme into data-theme', () => {
    expect(originTheme({ 'data-color-scheme': 'light' })).toEqual({ 'data-color-scheme': 'light', 'data-theme': 'light' });
  });

  it('omits an empty theme identity', () => {
    expect(originTheme({ 'data-admin-theme': '', 'data-theme': 'custom' })).toEqual({ 'data-theme': 'custom' });
  });

  it('lets an empty canonical scheme shadow a legacy scheme on the same node, copying data-theme as empty', () => {
    expect(originTheme({ 'data-color-scheme': '', 'data-theme': 'dark' })).toEqual({ 'data-theme': '' });
  });

  it('copies nothing when both scheme attributes are empty', () => {
    expect(originTheme({ 'data-color-scheme': '', 'data-theme': '' })).toEqual({});
  });
});

describe('CustomSelect outside interaction & portal', () => {
  it('closes when a mousedown lands outside the trigger and menu', async () => {
    const user = userEvent.setup();
    render(<CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('listbox')).toBeTruthy();
    act(() => { fireEvent.mouseDown(document.body); });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('stays open on mousedown inside the trigger', async () => {
    const user = userEvent.setup();
    render(<CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    await user.click(trigger);
    act(() => { fireEvent.mouseDown(trigger); });
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('stays open on mousedown inside the menu', async () => {
    const user = userEvent.setup();
    render(<CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    await user.click(screen.getByRole('combobox'));
    act(() => { fireEvent.mouseDown(screen.getByText('Beta')); });
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('renders the menu in a portal and repositions on scroll/resize', async () => {
    const user = userEvent.setup();
    render(<CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" />); // portal defaults true
    await user.click(screen.getByRole('combobox'));
    const menu = screen.getByRole('listbox');
    expect(menu.className).toContain('portal');
    // Portal menus render under document.body, not inside the .jini-select wrapper.
    expect(menu.closest('.jini-select')).toBeNull();
    act(() => { window.dispatchEvent(new Event('scroll')); });
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('does not reposition on scroll when not portaled', async () => {
    const user = userEvent.setup();
    render(<CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    await user.click(screen.getByRole('combobox'));
    act(() => { window.dispatchEvent(new Event('scroll')); });
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('hovering an option makes it the active descendant', async () => {
    const user = userEvent.setup();
    render(<CustomSelect value="a" options={OPTIONS3} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    const trigger = screen.getByRole('combobox');
    await user.click(trigger);
    fireEvent.mouseEnter(optionButton('Gamma'));
    expect(optionButton('Gamma').id).toBe(trigger.getAttribute('aria-activedescendant'));
  });
});

// Pure helpers — directly unit-testable without rendering.
describe('CustomSelect pure helpers', () => {
  it('isCustomSelectGroup distinguishes groups from leaf options', () => {
    expect(isCustomSelectGroup({ label: 'g', options: [] })).toBe(true);
    expect(isCustomSelectGroup({ value: 'a', label: 'A' })).toBe(false);
  });

  it('flattenCustomSelectOptions flattens groups and tags group labels', () => {
    const items: CustomSelectItem[] = [
      { label: 'Group', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
      { value: 'c', label: 'C' },
    ];
    const flat = flattenCustomSelectOptions(items);
    expect(flat.map((o) => o.value)).toEqual(['a', 'b', 'c']);
    expect(flat).toEqual([{ value: 'a', label: 'A', group: 'Group' }, { value: 'b', label: 'B', group: 'Group' }, { value: 'c', label: 'C' }]);
    expect(flat[0]?.group).toBe('Group');
    expect(flat[2]?.group).toBeUndefined();
  });

  it('computeCustomSelectMenuPosition drops below the trigger when there is room', () => {
    expect(
      computeCustomSelectMenuPosition(
        { top: 100, bottom: 130, left: 100, width: 200 },
        { width: 1000, height: 768 },
      ),
    ).toEqual({ top: 134, left: 100, width: 200, maxHeight: CUSTOM_SELECT_MAX_MENU_HEIGHT });
  });

  it('computeCustomSelectMenuPosition flips above the trigger when space below is tight', () => {
    expect(
      computeCustomSelectMenuPosition(
        { top: 700, bottom: 730, left: 100, width: 200 },
        { width: 1000, height: 768 },
      ),
    ).toEqual({ top: 396, left: 100, width: 200, maxHeight: CUSTOM_SELECT_MAX_MENU_HEIGHT });
  });

  it('computeCustomSelectMenuPosition keeps below when tight but with no more room above', () => {
    expect(
      computeCustomSelectMenuPosition(
        { top: 10, bottom: 40, left: 100, width: 200 },
        { width: 1000, height: 150 },
      ),
    ).toEqual({ top: 44, left: 100, width: 200, maxHeight: CUSTOM_SELECT_MIN_MENU_HEIGHT });
  });

  it('computeCustomSelectMenuPosition clamps the left edge into the viewport', () => {
    const pos = computeCustomSelectMenuPosition(
      { top: 100, bottom: 130, left: 5000, width: 200 },
      { width: 1000, height: 768 },
    );
    expect(pos.left).toBe(788);
  });

  it('nextCustomSelectActiveValue returns null when nothing is enabled', () => {
    expect(nextCustomSelectActiveValue([], 'a', 1)).toBeNull();
  });

  it('nextCustomSelectActiveValue wraps forward and backward', () => {
    const enabled: CustomSelectOption[] = OPTIONS3;
    expect(nextCustomSelectActiveValue(enabled, 'c', 1)).toBe('a'); // wrap forward
    expect(nextCustomSelectActiveValue(enabled, 'a', -1)).toBe('c'); // wrap backward
  });

  it('nextCustomSelectActiveValue starts at the first option when the active value is unknown', () => {
    expect(nextCustomSelectActiveValue(OPTIONS3, 'zzz', -1)).toBe('a');
  });

  it('resolveInitialCustomSelectActiveValue prefers the enabled selected value', () => {
    expect(resolveInitialCustomSelectActiveValue(OPTIONS3, OPTIONS3, 'b')).toBe('b');
  });

  it('resolveInitialCustomSelectActiveValue falls back to the first enabled option', () => {
    const flat: CustomSelectOption[] = [
      { value: 'a', label: 'A', disabled: true },
      { value: 'b', label: 'B' },
    ];
    const enabled = flat.filter((o) => !o.disabled);
    expect(resolveInitialCustomSelectActiveValue(flat, enabled, 'a')).toBe('b'); // 'a' disabled
  });

  it('resolveInitialCustomSelectActiveValue returns empty string when nothing is selectable', () => {
    const flat: CustomSelectOption[] = [{ value: 'a', label: 'A', disabled: true }];
    expect(resolveInitialCustomSelectActiveValue(flat, [], 'x')).toBe('');
  });

  it('isSelectEventInside detects the trigger, the menu, and outside targets', () => {
    const button = document.createElement('button');
    const inButton = document.createElement('span');
    button.appendChild(inButton);
    const menu = document.createElement('div');
    const inMenu = document.createElement('span');
    menu.appendChild(inMenu);
    const outside = document.createElement('div');

    expect(isSelectEventInside({ target: inButton, trigger: button, panel: menu })).toBe(true); // in trigger
    expect(isSelectEventInside({ target: inMenu, trigger: null, panel: menu })).toBe(true); // trigger absent, in menu
    expect(isSelectEventInside({ target: outside, trigger: button, panel: menu })).toBe(false); // neither
    expect(isSelectEventInside({ target: outside, trigger: null, panel: null })).toBe(false); // both absent
  });
});

// The pure reconciler — covers the guard the effect's [open, value] flow can't reach.
describe('reconcileCustomSelectActiveValue', () => {
  const flat: CustomSelectOption[] = OPTIONS3;
  const enabled = flat;

  it('resets tracking refs and leaves the active value alone while closed', () => {
    const result = reconcileCustomSelectActiveValue({
      open: false, value: 'a', wasOpen: true, activeSourceValue: 'a', flatOptions: flat, enabledOptions: enabled,
    });
    expect(result).toEqual({ wasOpen: false, activeSourceValue: 'a' });
    expect(result.nextActiveValue).toBeUndefined();
  });

  it('does nothing when already reconciled for the same open value', () => {
    const result = reconcileCustomSelectActiveValue({
      open: true, value: 'a', wasOpen: true, activeSourceValue: 'a', flatOptions: flat, enabledOptions: enabled,
    });
    expect(result).toEqual({ wasOpen: true, activeSourceValue: 'a' });
    expect(result.nextActiveValue).toBeUndefined();
  });

  it('initializes the active value on a fresh open', () => {
    const result = reconcileCustomSelectActiveValue({
      open: true, value: 'b', wasOpen: false, activeSourceValue: 'a', flatOptions: flat, enabledOptions: enabled,
    });
    expect(result).toEqual({ wasOpen: true, activeSourceValue: 'b', nextActiveValue: 'b' });
  });

  it('re-initializes the active value when the value changes while open', () => {
    const result = reconcileCustomSelectActiveValue({
      open: true, value: 'c', wasOpen: true, activeSourceValue: 'a', flatOptions: flat, enabledOptions: enabled,
    });
    expect(result.nextActiveValue).toBe('c');
  });
});

// The hook in isolation — covers the defensive updatePosition guard and the
// choose path where the trigger button ref is null (no rendered DOM).
describe('useCustomSelect', () => {
  it('starts closed with the value as the active option and no position', () => {
    const { result } = renderHook(() =>
      useCustomSelect({ value: 'a', options: OPTIONS, onChange: vi.fn(), portal: true }),
    );
    expect(result.current.open).toBe(false);
    expect(result.current.activeValue).toBe('a');
    expect(result.current.position).toBeNull();
    expect(result.current.activeOptionId).toBeUndefined();
    expect(result.current.selectedLabel).toBe('Alpha');
  });

  it('updatePosition is a no-op when the trigger ref is not mounted', () => {
    const { result } = renderHook(() =>
      useCustomSelect({ value: 'a', options: OPTIONS, onChange: vi.fn(), portal: true }),
    );
    act(() => { result.current.updatePosition(); });
    expect(result.current.position).toBeNull();
  });

  it('shared popover measurement is a no-op when the trigger ref is not mounted', () => {
    const measurePosition = vi.fn(() => ({ top: 10 }));
    const { result } = renderHook(() => useSelectPopover({ measurePosition }));
    act(() => { result.current.updatePosition(); });
    expect(result.current.position).toBeNull();
    expect(measurePosition).not.toHaveBeenCalled();
  });

  it('choose commits an enabled value even with no mounted trigger to refocus', () => {
    const onChange = vi.fn();
    const { result } = renderHook(() =>
      useCustomSelect({ value: 'a', options: OPTIONS, onChange, portal: false }),
    );
    act(() => { result.current.choose('b'); });
    expect(onChange).toHaveBeenCalledWith('b');
  });

  it('choose ignores unknown and disabled values', () => {
    const onChange = vi.fn();
    const { result } = renderHook(() =>
      useCustomSelect({ value: 'a', options: OPTIONS, onChange, portal: false }),
    );
    act(() => { result.current.choose('zzz'); }); // unknown
    act(() => { result.current.choose('c'); }); // disabled
    expect(onChange).not.toHaveBeenCalled();
  });

  it('toggleOpen opens and closes, driving the portal position effect', () => {
    const { result } = renderHook(() =>
      useCustomSelect({ value: 'a', options: OPTIONS, onChange: vi.fn(), portal: true }),
    );
    act(() => { result.current.toggleOpen(); });
    expect(result.current.open).toBe(true);
    act(() => { result.current.toggleOpen(); });
    expect(result.current.open).toBe(false);
    expect(result.current.position).toBeNull();
  });

  it('uses the placeholder for the trigger label when the value has no match', () => {
    const { result } = renderHook(() =>
      useCustomSelect({ value: 'nope', options: OPTIONS, onChange: vi.fn(), portal: false, placeholder: 'Pick one' }),
    );
    expect(result.current.selectedLabel).toBe('Pick one');
  });
});

// The listbox row leaf, rendered directly to pin its class-name branches.
describe('CustomSelectOptionButton', () => {
  it('marks a selected + active option and reports hover and click', () => {
    const onChoose = vi.fn();
    const onActive = vi.fn();
    render(
      <CustomSelectOptionButton
        option={{ value: 'x', label: 'Ex' }}
        selected
        active
        id="opt-x"
        onChoose={onChoose}
        onActive={onActive}
      />,
    );
    const button = screen.getByRole('option');
    expect(button.className).toContain('selected');
    expect(button.className).toContain('active');
    expect(button.id).toBe('opt-x');
    fireEvent.mouseEnter(button);
    expect(onActive).toHaveBeenCalledWith('x');
    fireEvent.click(button);
    expect(onChoose).toHaveBeenCalledWith('x');
  });

  it('omits selected/active classes and disables a disabled option', () => {
    render(
      <CustomSelectOptionButton
        option={{ value: 'y', label: 'Why', disabled: true }}
        selected={false}
        active={false}
        id={undefined}
        onChoose={vi.fn()}
        onActive={vi.fn()}
      />,
    );
    const button = screen.getByRole('option') as HTMLButtonElement;
    expect(button.className).not.toContain('selected');
    expect(button.className).not.toContain('active');
    expect(button.disabled).toBe(true);
  });
});

describe('CustomSelect with hook override prop', () => {
  it('uses useCustomSelect hook prop to render a forced closed state (state 1)', () => {
    const mockToggleOpen = vi.fn();
    const customHook = () => ({
      idBase: 'test-select',
      buttonRef: { current: null },
      menuRef: { current: null },
      open: false,
      activeValue: '',
      position: null,
      selectedLabel: 'Injected Label A',
      optionIdByValue: new Map([['opt1', 'opt1-id']]),
      activeOptionId: undefined,
      updatePosition: vi.fn(),
      toggleOpen: mockToggleOpen,
      setActiveValue: vi.fn(),
      choose: vi.fn(),
      onButtonKeyDown: vi.fn(),
      onMenuKeyDown: vi.fn(),
    });

    render(
      <CustomSelect
        value="opt1"
        options={[{ value: 'opt1', label: 'Option 1' }]}
        onChange={vi.fn()}
        ariaLabel="Select Option"
        useCustomSelect={customHook}
      />,
    );

    const trigger = screen.getByRole('combobox');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('Injected Label A')).toBeTruthy();
    expect(screen.queryByRole('listbox')).toBeNull();

    fireEvent.click(trigger);
    expect(mockToggleOpen).toHaveBeenCalledTimes(1);
  });

  it('uses useCustomSelect hook prop to render a forced open state with active option (state 2)', () => {
    const mockChoose = vi.fn();
    const mockSetActiveValue = vi.fn();
    const customHook = () => ({
      idBase: 'test-select',
      buttonRef: { current: null },
      menuRef: { current: null },
      open: true,
      activeValue: 'opt2',
      position: null,
      selectedLabel: 'Option 1',
      optionIdByValue: new Map([
        ['opt1', 'opt1-id'],
        ['opt2', 'opt2-id'],
      ]),
      activeOptionId: 'opt2-id',
      updatePosition: vi.fn(),
      toggleOpen: vi.fn(),
      setActiveValue: mockSetActiveValue,
      choose: mockChoose,
      onButtonKeyDown: vi.fn(),
      onMenuKeyDown: vi.fn(),
    });

    render(
      <CustomSelect
        value="opt1"
        options={[
          { value: 'opt1', label: 'Option 1' },
          { value: 'opt2', label: 'Option 2' },
        ]}
        onChange={vi.fn()}
        ariaLabel="Select Option"
        portal={false}
        useCustomSelect={customHook}
      />,
    );

    const listbox = screen.getByRole('listbox');
    expect(listbox).toBeTruthy();
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(options[1]!.className).toContain('active');
    expect(options[0]!.className).not.toContain('active');

    fireEvent.click(options[1]!);
    expect(mockChoose).toHaveBeenCalledWith('opt2');
  });

  it('renders menuHeader inside the open menu, above the options', async () => {
    const user = userEvent.setup();
    render(
      <CustomSelect
        value="a"
        options={OPTIONS}
        onChange={vi.fn()}
        ariaLabel="Pick"
        portal={false}
        menuHeader={<input aria-label="Filter" data-testid="menu-header-input" />}
      />,
    );
    // Not rendered until the menu opens — it lives inside the listbox.
    expect(screen.queryByTestId('menu-header-input')).not.toBeInTheDocument();
    await user.click(screen.getByRole('combobox'));
    const header = screen.getByTestId('menu-header-input');
    expect(header).toBeInTheDocument();
    expect(screen.getByRole('listbox')).toContainElement(header);
  });

  it('omitting menuHeader changes nothing about the menu contents', async () => {
    const user = userEvent.setup();
    render(<CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('listbox').firstElementChild).not.toBeNull();
    expect(screen.getAllByRole('option')).toHaveLength(OPTIONS.length);
  });

  it('reports open/close transitions via onOpenChange', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(
      <CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" portal={false} onOpenChange={onOpenChange} />,
    );
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    onOpenChange.mockClear();

    await user.click(screen.getByRole('combobox'));
    expect(onOpenChange).toHaveBeenCalledWith(true);

    await user.click(screen.getByText('Beta'));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('does not error when onOpenChange is omitted and the menu opens and closes', async () => {
    const user = userEvent.setup();
    render(<CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" portal={false} />);
    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByText('Beta'));
    // Reaching here without throwing is the assertion — the ref-based
    // `onOpenChangeRef.current?.()` call must tolerate `undefined`.
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('an unmemoized onOpenChange prop does not re-fire on every render, only on real open/close transitions', async () => {
    const user = userEvent.setup();
    const calls: boolean[] = [];
    function Wrapper() {
      const [, setTick] = useState(0);
      return (
        <CustomSelect
          value="a"
          options={OPTIONS}
          onChange={vi.fn()}
          ariaLabel="Pick"
          portal={false}
          // A fresh closure every render — this is the case the ref exists to guard.
          onOpenChange={(open) => calls.push(open)}
          onFocus={() => setTick((n) => n + 1)}
        />
      );
    }
    render(<Wrapper />);
    expect(calls).toEqual([false]);
    screen.getByRole('combobox').focus();
    await user.click(screen.getByRole('combobox'));
    expect(calls).toEqual([false, true]);
  });
});

describe('CustomSelect shared popover lifecycle', () => {
  it('portals to the nearest native dialog and consumes only the dropdown Escape', () => {
    const onHostKeyDown = vi.fn(), onChange = vi.fn();
    render(<dialog open onKeyDown={onHostKeyDown}>
      <CustomSelect value="a" options={OPTIONS} onChange={onChange} ariaLabel="Pick" menuHeader={<input aria-label="Search" />} />
    </dialog>);
    const trigger = screen.getByRole('combobox');
    fireEvent.click(trigger);
    const menu = screen.getByRole('listbox');
    expect(menu.parentElement).toBe(trigger.closest('dialog'));
    const search = screen.getByRole('textbox', { name: 'Search' });
    search.focus();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(onHostKeyDown).not.toHaveBeenCalled();
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(onHostKeyDown).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('uses an explicit portal container and removes the menu on dismissal', () => {
    const container = document.createElement('div');
    document.body.append(container);
    try {
      const view = render(<CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" portalContainer={container} />);
      const trigger = screen.getByRole('combobox');
      fireEvent.click(trigger);
      expect(screen.getByRole('listbox').parentElement).toBe(container);
      fireEvent.keyDown(trigger, { key: 'Escape' });
      expect(container.childElementCount).toBe(0);
      view.unmount();
    } finally { container.remove(); }
  });

  it.each([false, true])('returns Tab to the trigger DOM neighbours from injected search (backward: %s)', (shiftKey) => {
    render(<>
      <button type="button">Before</button>
      <CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" menuHeader={<input aria-label="Search" />} />
      <button type="button">After</button>
    </>);
    fireEvent.click(screen.getByRole('combobox'));
    const search = screen.getByRole('textbox', { name: 'Search' });
    search.focus();
    fireEvent.keyDown(search, { key: 'Tab', shiftKey });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: shiftKey ? 'Before' : 'After' }));
  });

  it('keeps Tab within a modal native dialog', () => {
    render(<>
      <button type="button">Outside</button>
      <dialog open>
        <CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" menuHeader={<input aria-label="Search" />} />
      </dialog>
    </>);
    const trigger = screen.getByRole('combobox'), dialog = trigger.closest('dialog')!;
    const matches = dialog.matches.bind(dialog);
    // jsdom has no modal top layer; fake the modal query while exercising actual portal/focus behavior.
    const modalState = vi.spyOn(dialog, 'matches').mockImplementation((selector) => selector === ':modal' || matches(selector));
    try {
      fireEvent.click(trigger);
      const search = screen.getByRole('textbox', { name: 'Search' });
      search.focus();
      fireEvent.keyDown(search, { key: 'Tab' });
      expect(screen.queryByRole('listbox')).toBeNull();
      expect(document.activeElement).toBe(trigger);
    } finally { modalState.mockRestore(); }
  });
});

describe('CustomSelect portal origin theme and scheme', () => {
  it('copies the nearest scheme and theme identity independently, preserving local light pins', async () => {
    render(
      <div data-admin-theme="glass" data-color-scheme="dark">
        <div data-theme="light">
          <CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" />
        </div>
      </div>,
    );
    await userEvent.click(screen.getByRole('combobox'));
    const menu = screen.getByRole('listbox');
    expect(menu.parentElement).toBe(document.body);
    expect(menu).toHaveAttribute('data-admin-theme', 'glass');
    expect(menu).toHaveAttribute('data-color-scheme', 'light');
    expect(menu).toHaveAttribute('data-theme', 'light');
  });

  it('updates an open portal for canonical scheme changes, theme switches and attribute removal', async () => {
    const view = render(
      <div data-admin-theme="glass" data-color-scheme="dark" data-theme="light">
        <CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" />
      </div>,
    );
    const origin = view.container.firstElementChild!;
    await userEvent.click(screen.getByRole('combobox'));
    const menu = screen.getByRole('listbox');
    // The canonical scheme wins over a conflicting legacy attribute on the same node.
    expect(menu).toHaveAttribute('data-color-scheme', 'dark');
    expect(menu).toHaveAttribute('data-theme', 'dark');
    act(() => {
      origin.setAttribute('data-admin-theme', 'classic');
      origin.setAttribute('data-color-scheme', 'light');
    });
    await waitFor(() => expect(menu).toHaveAttribute('data-admin-theme', 'classic'));
    expect(menu).toHaveAttribute('data-color-scheme', 'light');
    expect(menu).toHaveAttribute('data-theme', 'light');
    act(() => {
      origin.removeAttribute('data-color-scheme');
      origin.setAttribute('data-theme', 'dark');
    });
    await waitFor(() => expect(menu).toHaveAttribute('data-color-scheme', 'dark'));
    act(() => {
      origin.removeAttribute('data-admin-theme');
      origin.removeAttribute('data-theme');
    });
    await waitFor(() => expect(menu).not.toHaveAttribute('data-admin-theme'));
    expect(menu).not.toHaveAttribute('data-color-scheme');
    expect(menu).not.toHaveAttribute('data-theme');
    // Attribute propagation must not disturb the menu's existing keyboard/selection lifecycle.
    await userEvent.click(screen.getByRole('option', { name: 'Beta' }));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveFocus();
  });

  it('leaves inline menus inside their original theme scope without copied attributes', async () => {
    render(
      <div data-admin-theme="glass" data-color-scheme="dark">
        <CustomSelect value="a" options={OPTIONS} onChange={vi.fn()} ariaLabel="Pick" portal={false} />
      </div>,
    );
    await userEvent.click(screen.getByRole('combobox'));
    const menu = screen.getByRole('listbox');
    expect(menu).not.toHaveAttribute('data-admin-theme');
    expect(menu).not.toHaveAttribute('data-color-scheme');
    expect(menu).not.toHaveAttribute('data-theme');
    expect(menu.closest('[data-admin-theme]')).toHaveAttribute('data-admin-theme', 'glass');
  });

  it('has no attributes without an origin and preserves non-scheme legacy themes', () => {
    expect(resolveCustomSelectOriginTheme({ trigger: null })).toEqual({});
    const trigger = document.createElement('button');
    expect(resolveCustomSelectOriginTheme({ trigger })).toEqual({});
    trigger.setAttribute('data-theme', 'custom');
    expect(resolveCustomSelectOriginTheme({ trigger })).toEqual({ 'data-theme': 'custom' });
  });
});

describe('CustomSelect compatibility hit testing', () => {
  it('isCustomSelectEventInside detects the trigger, the menu, and outside targets', () => {
    const button = document.createElement('button');
    const inButton = document.createElement('span');
    button.appendChild(inButton);
    const menu = document.createElement('div');
    const inMenu = document.createElement('span');
    menu.appendChild(inMenu);
    const outside = document.createElement('div');

    expect(isCustomSelectEventInside({ target: inButton, button, menu })).toBe(true); // in trigger
    expect(isCustomSelectEventInside({ target: inMenu, button: null, menu })).toBe(true); // trigger absent, in menu
    expect(isCustomSelectEventInside({ target: outside, button, menu })).toBe(false); // neither
    expect(isCustomSelectEventInside({ target: outside, button: null, menu: null })).toBe(false); // both absent
  });
});
