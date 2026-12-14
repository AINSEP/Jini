import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { createPluginUiLookController } from '../look-controller.js';
import { PLUGIN_UI_LAYER_ORDER } from '../layers.js';

// JSDOM cannot apply cascade layers or @scope, so these tests check the attributes and sheets the
// controller manages. The cascade itself is the browser's job.
function page() {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>
    <div id="a" data-jini-plugin="calendar"><section class="jini-calendar"></section></div>
    <div id="b" data-jini-plugin="calendar"></div>
    <div id="c" data-jini-plugin="notes"></div>
  </body></html>`);
  const { document } = dom.window;
  const look = (id: string) => document.getElementById(id)!.getAttribute('data-jini-look');
  const styles = () => [...document.head.querySelectorAll('style')].map(style => style.textContent ?? '');
  return { dom, document, look, styles };
}

/** A realm with constructable stylesheets, which JSDOM lacks. */
function adoptingPage() {
  const view = page();
  class FakeSheet {
    text = '';
    replaceSync(text: string) {
      this.text = text;
    }
  }
  Object.defineProperty(view.dom.window, 'CSSStyleSheet', { value: FakeSheet, configurable: true });
  Object.defineProperty(view.document, 'adoptedStyleSheets', { value: [], writable: true, configurable: true });
  const adopted = () => (view.document as unknown as { adoptedStyleSheets: FakeSheet[] }).adoptedStyleSheets.map(sheet => sheet.text);
  return { ...view, adopted };
}

describe('createPluginUiLookController', () => {
  it('stamps the stored or default look on mounted roots and switches every root of one plugin without touching others', () => {
    const { document, look } = page();
    const controller = createPluginUiLookController({ document }, { looks: { notes: 'custom' } });
    expect(controller.applyTo(document.getElementById('a')!)).toBe('own');
    expect(controller.applyTo(document.getElementById('c')!)).toBe('custom');
    controller.setLook({ pluginId: 'calendar', look: 'match-host' });
    expect([look('a'), look('b'), look('c')]).toEqual(['match-host', 'match-host', 'custom']);
    expect(controller.getLook({ pluginId: 'calendar' })).toBe('match-host');
    expect(controller.getLook({ pluginId: 'unseen' })).toBe('own');
  });

  it('applies a remembered look to roots mounted after the switch', () => {
    const { document } = page();
    const controller = createPluginUiLookController({ document }, { defaultLook: 'match-host' });
    controller.setLook({ pluginId: 'later', look: 'own+overrides' });
    const root = document.createElement('div');
    root.setAttribute('data-jini-plugin', 'later');
    expect(controller.applyTo(root)).toBe('own+overrides');
    expect(root.getAttribute('data-jini-look')).toBe('own+overrides');
    expect(controller.getLook({ pluginId: 'other' })).toBe('match-host');
  });

  it('falls back to style elements, and unloads only what it added', () => {
    const { document, styles } = page();
    const controller = createPluginUiLookController({ document });
    expect(styles()).toEqual([PLUGIN_UI_LAYER_ORDER]);
    const remove = controller.addSheet({ look: 'match-host', css: 'button { border-radius: 9px }' }, { source: 'host-match.css' });
    controller.addSheet({ look: 'custom', css: '.jini-calendar { color: red }' }, { pluginId: 'calendar' });
    expect(styles()[1]).toContain('@layer host-match {');
    expect(styles()[2]).toContain('@scope ([data-jini-plugin="calendar"][data-jini-look="custom"])');
    remove();
    remove();
    expect(styles()).toHaveLength(2);
    controller.destroy();
    expect(styles()).toEqual([]);
  });

  it('uses constructed stylesheets when the realm supports them', () => {
    const { document, adopted, styles } = adoptingPage();
    const controller = createPluginUiLookController({ document });
    const remove = controller.addSheet({ look: 'own+overrides', css: '.a { color: red }' });
    expect(adopted()).toHaveLength(2);
    expect(adopted()[0]).toBe(PLUGIN_UI_LAYER_ORDER);
    expect(adopted()[1]).toContain('@layer overrides {');
    expect(styles()).toEqual([]);
    remove();
    expect(adopted()).toEqual([PLUGIN_UI_LAYER_ORDER]);
    controller.destroy();
    expect(adopted()).toEqual([]);
  });

  it('refuses bad roots, looks, ids and sheets with specific messages', () => {
    const { document } = page();
    expect(() => createPluginUiLookController({ document }, { defaultLook: 'loud' as never })).toThrow('Unknown plugin UI look "loud"');
    expect(() => createPluginUiLookController({ document }, { looks: { 'bad"id': 'own' } })).toThrow('cannot name a plugin UI root');
    const controller = createPluginUiLookController({ document });
    expect(() => controller.applyTo(document.body)).toThrow('A plugin UI root needs the data-jini-plugin attribute; mount the element the fragment reader returns.');
    expect(() => controller.setLook({ pluginId: 'calendar', look: 'plain' as never })).toThrow('use one of own, match-host, own+overrides, custom');
    expect(() => controller.addSheet({ look: 'custom', css: "@import 'x.css';" }, { source: 'custom.css' }))
      .toThrow('Plugin stylesheet custom.css refused: @import cannot be scoped');
  });
});
