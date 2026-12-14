import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { adoptFullCalendarStyles } from '../fullcalendar-styles.js';
import { createPluginUiLookController } from '../look-controller.js';

function page() {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div data-jini-plugin="calendar"></div></body></html>');
  const { document } = dom.window;
  const controller = createPluginUiLookController({ document });
  const styles = () => [...document.head.querySelectorAll('style')].map(style => style.textContent ?? '');
  const vendor = () => styles().filter(text => text.includes('@layer jini-plugin.vendor'));
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const addStyle = (css: string) => {
    const style = document.createElement('style');
    style.setAttribute('data-fullcalendar', '');
    style.textContent = css;
    document.head.append(style);
    return style;
  };
  return { document, controller, styles, vendor, tick, addStyle };
}

describe('adoptFullCalendarStyles', () => {
  it('adopts an existing sheet into the vendor layer, then disables the original', () => {
    const { document, controller, vendor } = page();
    const style = document.createElement('style');
    style.setAttribute('data-fullcalendar', '');
    style.textContent = '.fc { color: red }';
    document.head.append(style);
    const adoption = adoptFullCalendarStyles({ controller, document, pluginId: 'calendar' });
    expect(vendor()).toHaveLength(1);
    expect(vendor()[0]).toContain('.fc { color: red }');
    expect(style.disabled).toBe(true);
    adoption.dispose();
  });

  it('watches future sheets, updates on text changes and unloads on removal', async () => {
    const { controller, document, vendor, tick, addStyle } = page();
    const adoption = adoptFullCalendarStyles({ controller, document, pluginId: 'calendar' });
    const style = addStyle('.fc { color: red }');
    await tick();
    expect(style.disabled).toBe(true);
    expect(vendor()[0]).toContain('color: red');

    style.textContent = '.fc { color: blue }';
    await tick();
    expect(vendor()).toHaveLength(1);
    expect(vendor()[0]).toContain('color: blue');
    expect(vendor()[0]).not.toContain('color: red');

    style.remove();
    await tick();
    expect(vendor()).toEqual([]);
    expect(style.disabled).toBe(false);
    adoption.dispose();
  });

  it('restores each original enabled state and stops observing on dispose', async () => {
    const { controller, document, vendor, tick, addStyle } = page();
    const enabled = addStyle('.fc { color: red }');
    const second = addStyle('.fc { color: teal }');
    const disabled = addStyle('.fc { color: blue }');
    disabled.disabled = true;
    const adoption = adoptFullCalendarStyles({ controller, document, pluginId: 'calendar' });
    expect(vendor()).toHaveLength(2);
    expect(vendor().join('')).not.toContain('blue');
    adoption.dispose();
    expect(vendor()).toEqual([]);
    expect(enabled.disabled).toBe(false);
    expect(second.disabled).toBe(false);
    expect(disabled.disabled).toBe(true);

    addStyle('.fc { color: green }');
    adoption.refresh();
    await tick();
    expect(vendor()).toEqual([]);
  });

  it('never touches unrelated style tags, and keeps the original enabled when adoption fails', () => {
    const { controller, document, vendor } = page();
    const unrelated = document.createElement('style');
    // jsdom does not implement HTMLStyleElement.disabled. Seed the browser's enabled state.
    unrelated.disabled = false;
    unrelated.textContent = 'button { color: red }';
    document.head.append(unrelated);
    const failing = document.createElement('style');
    failing.disabled = false;
    failing.setAttribute('data-fullcalendar', '');
    failing.textContent = "@import 'more.css';";
    document.head.append(failing);
    const errors: string[] = [];
    const adoption = adoptFullCalendarStyles({ controller, document, pluginId: 'calendar' }, { onRefusal: error => errors.push(error.message) });
    expect(errors).toEqual(["Plugin stylesheet style[data-fullcalendar] refused: @import cannot be scoped to the plugin root; list each stylesheet in the fragment's data-assets instead."]);
    expect(vendor()).toEqual([]);
    expect(failing.disabled).toBe(false);
    expect(unrelated.disabled).toBe(false);
    expect(unrelated.textContent).toBe('button { color: red }');
    adoption.dispose();
  });

  it('reads CSSOM rules for sheets built with insertRule, refreshed explicitly', () => {
    const { controller, document, vendor, addStyle } = page();
    const style = addStyle('');
    const adoption = adoptFullCalendarStyles({ controller, document, pluginId: 'calendar' });
    expect(vendor()).toEqual([]);
    style.sheet!.insertRule('.fc-button { color: red }');
    adoption.refresh();
    expect(vendor()[0]).toContain('.fc-button');
    adoption.dispose();
  });
});
