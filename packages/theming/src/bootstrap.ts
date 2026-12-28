/**
 * Paint the saved theme before the app's modules load. `startAppearance({ firstPaint: true })` saves
 * what it painted; the classic script built here puts it back while the document is still parsing.
 * It needs no browser, so a build step or a server can call this to fill its HTML template.
 */
import { firstPaintKey } from './first-paint-key.js';

export type FirstPaintScriptOptions = {
  /** The cacheKey given to `startAppearance`. */
  cacheKey: string;
  /** CSP nonce for the style elements. Defaults to the script element's own nonce. */
  nonce?: string;
};

export { firstPaintKey };

// Written as text, not a function's source: a bundler may rewrite a function to call its own helpers.
const script = `function (key, nonce) {
  try {
    var saved = JSON.parse(localStorage.getItem(key));
    if (!saved || saved.version !== 1) return;
    var root = document.documentElement, attributes = saved.attributes;
    var pictures = [['--canvas-image', saved.backdrop], ['--preblurred-wallpaper-image', saved.preblurred]];
    var own = nonce || (document.currentScript && document.currentScript.nonce);
    saved.layers.forEach(function (layer) {
      var sheet = document.createElement('style'), css = layer[1];
      pictures.forEach(function (entry) {
        if (layer[0] !== 'imported' || !entry[1]) return;
        css += '\\n:root { ' + entry[0] + ': url(' + JSON.stringify(entry[1].light) + '); }'
          + '\\n:root[data-color-scheme="dark"] { ' + entry[0] + ': url(' + JSON.stringify(entry[1].dark) + '); }';
      });
      sheet.setAttribute('data-jini-theme-layer', layer[0]);
      if (own) sheet.nonce = own;
      sheet.textContent = css;
      document.head.appendChild(sheet);
    });
    Object.keys(attributes).forEach(function (name) {
      if (name.indexOf('data-') === 0) root.setAttribute(name, attributes[name]);
    });
    var mode = attributes['data-color-mode'];
    var dark = mode === 'dark' || (mode !== 'light' && !!window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    root.setAttribute('data-color-scheme', dark ? 'dark' : 'light');
  } catch (error) {
    console.warn('The saved appearance could not be painted.', error);
  }
}`;

// A value must not be able to end the script element it is written into.
const literal = (value: string): string => JSON.stringify(value).replace(/</g, '\\u003c');

/**
 * The body of a classic (not module, not deferred) script for the document head, after the host's
 * stylesheets. It does nothing until `startAppearance` has saved a look under the same cacheKey.
 */
export function appearanceFirstPaintScript({ cacheKey, nonce = '' }: FirstPaintScriptOptions): string {
  return `(${script})(${literal(firstPaintKey(cacheKey))}, ${literal(nonce)});`;
}
