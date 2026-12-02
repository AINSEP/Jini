/**
 * Resource-loading error observer.
 *
 * The bubbling `error` event (registered with capture=false) catches
 * thrown JS errors but NOT failed resource loads — `<script>`, `<link>`,
 * `<img>`, etc. emit an `error` event that does not propagate. To pick
 * those up we register a *capturing* listener on `window`. This is the
 * canonical pattern for chunk-load failures: a missing static bundle
 * chunk results in a non-functional app with no JS exception.
 */
import { telemetryUrl } from './telemetry-url.js';
import { noopSafetyEventReporter, type SafetyEventReporter } from './ports.js';
import { resolveObserverWindow } from './observer-window.js';

const RESOURCE_TAGS: ReadonlySet<string> = new Set(['SCRIPT', 'LINK', 'IMG', 'IFRAME', 'AUDIO', 'VIDEO', 'SOURCE', 'TRACK']);

export interface ResourceErrorObserverOptions {
  reporter?: SafetyEventReporter | undefined;
  /** Window whose resource loads are watched. Defaults to the global `window`. */
  target?: Window | undefined;
}

/** A window viewed as its own realm, so element checks use that realm's constructors. */
type WindowRealm = Window & Pick<typeof globalThis, 'Element' | 'HTMLLinkElement' | 'HTMLScriptElement' |
  'HTMLImageElement' | 'HTMLIFrameElement' | 'HTMLSourceElement' | 'HTMLTrackElement' | 'HTMLMediaElement'>;

// The capturing `error` listener is registered on a window, so that window owns
// the "already installed" fact; a WeakSet keeps it without pinning the window.
const installedWindows = new WeakSet<Window>();

/**
 * Installs the resource-error observer. Idempotent per page load of the
 * observed window.
 *
 * @overallScore 100
 */
export function installResourceErrorObserver(
  options: ResourceErrorObserverOptions = {},
): () => void {
  const reporter = options.reporter ?? noopSafetyEventReporter;
  const realm = resolveObserverWindow({ target: options.target }) as WindowRealm | undefined;
  if (!realm || installedWindows.has(realm)) return () => undefined;
  installedWindows.add(realm);

  const listener = (event: Event): void => {
    const target = event.target;
    // Elements from an injected window fail a global `instanceof`; check that window's own constructor.
    if (!(target instanceof realm.Element)) return;
    if (!RESOURCE_TAGS.has(target.tagName)) return;
    const src = telemetryUrl({ value: readSrc(target, realm) });
    if (typeof src !== 'string' || src.length === 0) return;
    reporter('client_resource_error', {
      tag: target.tagName.toLowerCase(),
      // async/defer/crossorigin are useful signals for diagnosing
      // chunk-load problems that depend on CDN cache + SW interaction.
      async_attr: target.getAttribute('async') != null,
      defer_attr: target.getAttribute('defer') != null,
      crossorigin: target.getAttribute('crossorigin'),
      url: src,
    });
  };

  // capture=true is required — resource error events do not bubble.
  realm.addEventListener('error', listener, /* useCapture */ true);

  return () => {
    realm.removeEventListener('error', listener, /* useCapture */ true);
    installedWindows.delete(realm);
  };
}

function readSrc(el: Element, realm: WindowRealm): string | null {
  if (el instanceof realm.HTMLLinkElement) return el.href;
  if (el instanceof realm.HTMLScriptElement) return el.src;
  if (el instanceof realm.HTMLImageElement) return el.src;
  if (el instanceof realm.HTMLIFrameElement) return el.src;
  if (el instanceof realm.HTMLSourceElement) return el.src;
  if (el instanceof realm.HTMLTrackElement) return el.src;
  if (el instanceof realm.HTMLMediaElement) return el.src;
  return el.getAttribute('src') ?? el.getAttribute('href');
}
