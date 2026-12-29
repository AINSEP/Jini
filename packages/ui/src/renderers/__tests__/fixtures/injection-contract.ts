/** Frozen pre-refactor wire bytes. Do not derive expectations from the production builders. */
export const DOCUMENT_STORAGE = `<script data-jini-sandbox-shim>(function(){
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
  document.addEventListener('click', function(e){
    if (!e.target || !(e.target instanceof Element)) return;
    var link = e.target.closest('a[href]');
    if (!link) return;
    var href = link.getAttribute('href');
    if (href === null) return;
    var isAnchor = href.indexOf('#') === 0 || href === '';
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
      var safe = false;
      try {
        var url = new URL(href, location.href);
        safe = url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:';
      } catch (_) {}
      safe && window.open(href, '_blank', 'noopener,noreferrer');
    }
  });
})();</script>`;

export const DOCUMENT_FOCUS = `<script data-jini-focus-guard>(function(){
  var lastTrustedInputAt = 0;
  function userActivated(){
    return Date.now() - lastTrustedInputAt < 1000;
  }
  function markTrustedInput(event){
    if (event && event.isTrusted) lastTrustedInputAt = Date.now();
  }
  document.addEventListener('pointerdown', markTrustedInput, true);
  document.addEventListener('keydown', markTrustedInput, true);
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

export const SRCDOC_STORAGE = `<script data-jini-sandbox-shim>(function(){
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
  document.addEventListener('click', (e) => {
    if (!e.target || !(e.target instanceof Element)) return;
    var link = e.target.closest('a[href]');
    if (!link) return;
    var href = link.getAttribute('href');
    if (href === null) return;
    var isAnchor = href.startsWith('#') || href === '';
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
      let safe = false;
      try {
        var url = new URL(href, location.href);
        safe =
          url.protocol === 'http:' ||
          url.protocol === 'https:' ||
          url.protocol === 'mailto:';
      } catch (_) {}
      safe && window.open(href, '_blank', 'noopener,noreferrer');
    }
  });
})();</script>`;

export const SRCDOC_FOCUS = `<script data-jini-preview-focus-guard>(function(){
  var lastTrustedInputAt = 0;
  function userActivated(){
    return Date.now() - lastTrustedInputAt < 1000;
  }
  function markTrustedInput(event){
    if (event && event.isTrusted) lastTrustedInputAt = Date.now();
  }
  document.addEventListener('pointerdown', function(event){
    markTrustedInput(event);
  }, true);
  document.addEventListener('keydown', function(event){
    markTrustedInput(event);
  }, true);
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

export const ACTIVATION = `<script data-jini-srcdoc-transport-activation>(function(){
  window.addEventListener('message', function(ev){
    // Only the embedding host may replace this document; nested frames are untrusted.
    if (ev.source !== window.parent) return;
    var data = ev && ev.data;
    if (!data || data.type !== 'jini:srcdoc-transport-activate' || typeof data.html !== 'string') return;
    document.open();
    document.write(data.html);
    document.close();
  });
})();</script>`;

export const LAZY_SHELL = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <script data-jini-lazy-srcdoc-transport>(function(){
      window.addEventListener('message', function(ev){
        // Only the embedding host may replace this document; nested frames are untrusted.
        if (ev.source !== window.parent) return;
        var data = ev && ev.data;
        if (!data || data.type !== 'jini:srcdoc-transport-activate' || typeof data.html !== 'string') return;
        document.open();
        document.write(data.html);
        document.close();
      });
      try {
        if (window.parent && window.parent !== window) {
          window.parent.postMessage({ type: 'jini:srcdoc-transport-ready' }, '*');
        }
      } catch (_) { /* sandboxed parent — host falls back to onLoad */ }
    })();</script>
  </head>
  <body></body>
</html>`;


export const SRCDOC_HISTORY = `<script data-jini-history-shim>(function(){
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

  function write(replace, state, url, securityError){
    var hash;
    if (url === undefined || url === null || String(url) === '') hash = entries ? entries[index].hash : location.hash;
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

  function traverse(delta){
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
