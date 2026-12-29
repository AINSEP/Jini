/**
 * Shared sandbox script generation. The builders have established byte-level
 * contracts: srcdoc uses modern link-handler syntax and a different focus
 * marker/listener spelling. Keep those serialization differences here; each
 * builder still owns its injection positions, defaults, CSP and bridges.
 */
type ScriptFormat = 'sandbox' | 'srcdoc';

/**
 * Script that shims `localStorage`/`sessionStorage` with an in-memory store
 * when the real Storage API throws, and intercepts `<a href>` clicks so
 * hash-only links scroll within the document (instead of attempting a
 * sandboxed top-level navigation) and `target="_blank"` links open via
 * `window.open` behind an `http:`/`https:`/`mailto:` scheme allow-list
 * (instead of being silently blocked by the iframe sandbox).
 */
// Sandboxed iframes (`sandbox="allow-scripts"`, deliberately without
// `allow-same-origin` — see `react/components/SrcDocSandbox.tsx`) raise a
// SecurityError on first `localStorage`/`sessionStorage` access. Many
// freeform-generated artifacts call `localStorage.getItem(...)` at the top
// of an IIFE with no try/catch — when it throws, the whole script aborts
// and the artifact renders blank. Installing a same-origin in-memory shim
// before any user script runs lets those artifacts degrade gracefully
// (position/state just doesn't persist across reloads) instead of crashing.
// The same script also intercepts same-document anchor navigation and
// `target="_blank"` links so they behave sanely inside a sandboxed iframe
// (`allow-popups`/`allow-popups-to-escape-sandbox` still required on the
// iframe itself for the latter to actually open).
export function buildStorageScript(
  { format }: { format: ScriptFormat },
  _optional: Record<string, never> = {},
): string {
  const modern = format === 'srcdoc';
  return storagePersistenceScript() + storageNavigationScript(modern);
}

function storagePersistenceScript(): string {
  return `<script data-jini-sandbox-shim>(function(){
  function makeStore(){
    var data = {};
    var api = {
      getItem: function(k){ return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function(k, v){ data[k] = String(v); },
      removeItem: function(k){ delete data[k]; },
      clear: function(){ data = {}; },
      key: function(i){ return Object.keys(data)[i] || null; }
    };
    Object.defineProperty(api, 'length', { get: function(){ return Object.keys(data).length; } });
    return api;
  }
  function tryShim(name){
    var works = false;
    try { works = !!window[name] && typeof window[name].getItem === 'function'; void window[name].length; }
    catch (_) { works = false; }
    if (works) return;
    try { Object.defineProperty(window, name, { configurable: true, value: makeStore() }); }
    catch (_) { try { window[name] = makeStore(); } catch (__) {} }
  }
  tryShim('localStorage');
  tryShim('sessionStorage');
`;
}

function storageNavigationScript(modern: boolean): string {
  return `  document.addEventListener('click', ${modern ? '(e) => {' : 'function(e){'}
    if (!e.target || !(e.target instanceof Element)) return;
    var link = e.target.closest('a[href]');
    if (!link) return;
    var href = link.getAttribute('href');
    if (href === null) return;
    var isAnchor = ${modern ? "href.startsWith('#')" : "href.indexOf('#') === 0"} || href === '';
    if (isAnchor) {
      e.preventDefault();
      if (href === '' || href === '#') {
        window.scrollTo({ top: 0 });
        history.replaceState(null, '', ' ');
      } else {
        var targetId = href.slice(1);
        var target = targetId ? document.getElementById(targetId) : null;
        if (target) {
          target.scrollIntoView();
          location.hash === href && history.replaceState(null, '', ' ');
          location.hash = href;
        }
      }
    } else if (link.getAttribute('target') === '_blank') {
      e.preventDefault();
      ${modern ? 'let' : 'var'} safe = false;
      try {
        var url = new URL(href, location.href);
        ${modern ? `safe =
          url.protocol === 'http:' ||
          url.protocol === 'https:' ||
          url.protocol === 'mailto:';` : "safe = url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:';"}
      } catch (_) {}
      safe && window.open(href, '_blank', 'noopener,noreferrer');
    }
  });
})();</script>`;
}

/**
 * Script that suppresses `focus()` calls (on `window` or any element) that
 * aren't the direct result of a real pointer/keyboard event within the
 * last second, so embedded content can't steal keyboard focus away from
 * the host page around it.
 */
export function buildFocusScript(
  { format }: { format: ScriptFormat },
  _optional: Record<string, never> = {},
): string {
  const preview = format === 'srcdoc';
  return `<script ${preview ? 'data-jini-preview-focus-guard' : 'data-jini-focus-guard'}>(function(){
  var lastTrustedInputAt = 0;
  function userActivated(){
    return Date.now() - lastTrustedInputAt < 1000;
  }
  function markTrustedInput(event){
    if (event && event.isTrusted) lastTrustedInputAt = Date.now();
  }
${preview ? `  document.addEventListener('pointerdown', function(event){
    markTrustedInput(event);
  }, true);
  document.addEventListener('keydown', function(event){
    markTrustedInput(event);
  }, true);` : `  document.addEventListener('pointerdown', markTrustedInput, true);
  document.addEventListener('keydown', markTrustedInput, true);`}
  try {
    var nativeWindowFocus = window.focus && window.focus.bind(window);
    Object.defineProperty(window, 'focus', {
      configurable: true,
      writable: true,
      value: function(){
        if (userActivated() && nativeWindowFocus) return nativeWindowFocus();
      }
    });
  } catch (_) {}
  try {
    var nativeElementFocus = HTMLElement.prototype.focus;
    Object.defineProperty(HTMLElement.prototype, 'focus', {
      configurable: true,
      writable: true,
      value: function(options){
        if (userActivated()) return nativeElementFocus.call(this, options);
      }
    });
  } catch (_) {}
})();</script>`;
}

/**
 * Script that stands in for the History API once the real one refuses a URL.
 *
 * A srcdoc frame without `allow-same-origin` has an opaque origin and the URL
 * `about:srcdoc`, so `pushState`/`replaceState` with almost any URL throw
 * SecurityError. Every call goes to the native API until the first such error;
 * from then on entries, `state`, `length`, `back`/`forward`/`go` and `popstate`
 * are kept in memory. Staying native after the switch is not an option: a native
 * push would add a session entry the in-memory list does not know about.
 *
 * `location` cannot be overridden, so a virtual path or query is never visible.
 * The fragment is mirrored into `location.hash` with a same-document
 * `location.replace`, which neither reloads the frame nor adds a session entry.
 * The events that replace fires are swallowed, because `pushState` fires none.
 *
 * Must run before any script of the previewed document, so that its listeners
 * are registered first and can stop those events.
 */
export function buildHistoryScript(): string {
  return historyStoreScript() + historyWriteScript() + historyTraversalScript();
}

/** Captured natives, the in-memory entries and the fragment mirror. */
function historyStoreScript(): string {
  return `<script data-jini-history-shim>(function(){
  var history = window.history;
  // A re-written document reuses the window: drop the previous document's overrides.
  ['pushState', 'replaceState', 'back', 'forward', 'go', 'state', 'length'].forEach(function(key){ delete history[key]; });
  var nativePush = history.pushState;
  var nativeReplace = history.replaceState;
  var nativeGo = history.go;
  var nativeBack = history.back;
  var nativeForward = history.forward;
  var entries = null;
  var index = 0;
  var offset = 0;
  var current = null;
  var swallowedPops = 0;
  var swallowedHashChanges = [];

  function copy(state){ return typeof structuredClone === 'function' ? structuredClone(state) : state; }

  function startVirtual(){
    offset = history.length - 1;
    current = history.state;
    entries = [{ state: copy(current), hash: location.hash }];
    Object.defineProperty(history, 'state', { configurable: true, get: function(){ return current; } });
    Object.defineProperty(history, 'length', { configurable: true, get: function(){ return offset + entries.length; } });
  }

  function syncHash(hash){
    if (location.hash === hash) return;
    var oldURL = location.href;
    var x = window.scrollX;
    var y = window.scrollY;
    // Counted before the call: popstate may fire during it or after it.
    swallowedPops += 1;
    location.replace(oldURL.split('#')[0] + (hash || '#'));
    swallowedHashChanges.push(oldURL + ' ' + location.href);
    window.scrollTo({ left: x, top: y, behavior: 'instant' });
  }

`;
}

/** `pushState`/`replaceState`: native until it refuses, in memory afterwards. */
function historyWriteScript(): string {
  return `  function write(replace, state, url, securityError){
    var hash;
    if (url == null || String(url) === '') hash = entries ? entries[index].hash : location.hash;
    else {
      // Only the fragment is observable, so any hierarchical base gives the same answer.
      try { hash = new URL(String(url), 'http://preview.invalid/').hash; }
      catch (_) { throw securityError; }
    }
    var stored = copy(state);
    if (!entries) startVirtual();
    if (!replace) { entries.splice(index + 1); index += 1; }
    entries[index] = { state: stored, hash: hash };
    current = copy(stored);
    syncHash(hash);
  }

  function writer(replace, nativeWrite){
    return function(state, title, url){
      if (!entries) {
        try { return nativeWrite.apply(history, arguments); }
        catch (error) {
          if (!error || error.name !== 'SecurityError') throw error;
          write(replace, state, url, error);
          return;
        }
      }
      write(replace, state, url, new DOMException('The URL is not valid.', 'SecurityError'));
    };
  }

`;
}

/** Traversal, the replaced History methods and the listeners that swallow or record events. */
function historyTraversalScript(): string {
  return `  function traverse(delta){
    setTimeout(function(){
      var next = index + delta;
      if (next < 0 || next >= entries.length) return;
      var oldURL = location.href;
      var oldHash = location.hash;
      index = next;
      current = copy(entries[index].state);
      syncHash(entries[index].hash);
      var newURL = location.href;
      var hashChanged = location.hash !== oldHash;
      window.dispatchEvent(new PopStateEvent('popstate', { state: current }));
      if (hashChanged) window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: oldURL, newURL: newURL }));
    }, 0);
  }

  function define(key, value){
    Object.defineProperty(history, key, { configurable: true, writable: true, value: value });
  }
  define('pushState', writer(false, nativePush));
  define('replaceState', writer(true, nativeReplace));
  define('back', function(){ if (entries) traverse(-1); else nativeBack.call(history); });
  define('forward', function(){ if (entries) traverse(1); else nativeForward.call(history); });
  define('go', function(delta){
    // go() and go(0) reload, which the native call still does.
    if (entries && (delta | 0) !== 0) traverse(delta | 0);
    else nativeGo.apply(history, arguments);
  });

  // isTrusted is false for the events traverse() dispatches, so those pass through.
  window.addEventListener('popstate', function(event){
    if (!entries || !event.isTrusted) return;
    if (swallowedPops > 0) { swallowedPops -= 1; event.stopImmediatePropagation(); return; }
    // A fragment link or \`location.hash =\` made a real entry: record it.
    if (location.hash === entries[index].hash) return;
    entries.splice(index + 1);
    index += 1;
    entries[index] = { state: null, hash: location.hash };
    current = null;
  }, true);
  window.addEventListener('hashchange', function(event){
    var at = swallowedHashChanges.indexOf(event.oldURL + ' ' + event.newURL);
    if (!event.isTrusted || at < 0) return;
    swallowedHashChanges.splice(at, 1);
    event.stopImmediatePropagation();
  }, true);
})();</script>`;
}
