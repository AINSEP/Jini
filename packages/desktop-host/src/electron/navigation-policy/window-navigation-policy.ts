/**
 * Windows and their popups can inherit privileged preloads, so only the original trusted
 * page may load in-app. Compare complete parsed origins: a string prefix also admits
 * http://127.0.0.1:4567@evil.example/ and http://127.0.0.1:45670/.
 * Only HTTP(S) links reach the OS, because openExternal dispatches file, smb and custom
 * schemes to whichever application claims them. Malformed URLs fail closed rather than
 * throwing out of a navigation callback, where an exception would not constitute denial.
 * The structural ports keep this boundary testable without importing Electron.
 */
/** Parsed URL boundaries for windows, renderer files and guest popups. Opaque origins fail closed. */
interface WindowOpenDetails {
  url: string;
}

type WindowOpenResponse = { action: "allow" } | { action: "deny" };

interface NavigationEvent {
  preventDefault(): void;
}

interface FrameNavigationEvent extends NavigationEvent {
  url: string;
  isMainFrame: boolean;
}

/** Native WebContents methods keep Electron's positional callback registration ABI. */
interface ElectronNavigableContents {
  setWindowOpenHandler(handler: (details: WindowOpenDetails) => WindowOpenResponse): void;
  on(event: "will-navigate", listener: (event: NavigationEvent & { url?: string }, url: string) => void): unknown;
  on(event: "will-frame-navigate", listener: (details: FrameNavigationEvent) => void): unknown;
  on(event: "will-redirect", listener: (details: FrameNavigationEvent) => void): unknown;
}

/** Object-shaped registration remains accepted until existing host glue is removed. */
interface LegacyNavigableContents {
  setWindowOpenHandler({ handler }: { handler: (details: WindowOpenDetails) => WindowOpenResponse }): void;
  on({ event, listener }: { event: "will-navigate"; listener: (args: { event: NavigationEvent; url: string }) => void }): unknown;
  on({ event, listener }: { event: "will-frame-navigate" | "will-redirect"; listener: (details: FrameNavigationEvent) => void }): unknown;
}

type NavigableContents = ElectronNavigableContents | LegacyNavigableContents;
type WindowOpenContents = Pick<ElectronNavigableContents, "setWindowOpenHandler"> | Pick<LegacyNavigableContents, "setWindowOpenHandler">;

// Positional on purpose: a type predicate can only name a whole parameter, not a destructured field.
function isNativeContents(contents: NavigableContents): contents is ElectronNavigableContents {
  // Electron's EventEmitter takes event + listener; the old registration object takes one arg.
  return contents.on.length !== 1;
}

/** A callable carrying its own handler supports the popup-only legacy surface as well as Electron.
 * No signature cast or Electron dependency is needed; both paths receive the identical callback.
 */
function registerWindowOpen({ contents, handler }: { contents: WindowOpenContents; handler: (details: WindowOpenDetails) => WindowOpenResponse }): void {
  contents.setWindowOpenHandler(Object.assign(handler, { handler }));
}

type ExternalNavigation = {
  externalNavigation?: "open";
  openExternal: (args: { url: string }) => void;
} | {
  externalNavigation: "deny";
  openExternal?: (args: { url: string }) => void;
};

type WindowPolicyOptions = ExternalNavigation & {
  /** One opt-in HTTP(S) origin, including the port for a non-default port. */
  devServerOrigin?: string | undefined;
  /** Explicit origin of an Electron-registered custom standard scheme, e.g. app://shell. */
  trustedCustomSchemeOrigin?: string | undefined;
  /** Deny all popups without handing them to the operating system. */
  popupPolicy?: "deny" | undefined;
};

type AppWindowPolicyOptions = WindowPolicyOptions & {
  appOrigin: string;

  /**
   * Sign-in pages always open in the user's default browser, never an in-app window. Checked
   * before the same-origin allowance, so an app-origin sign-in link is handed off too. Absent:
   * behavior is unchanged.
   */
  isExternalSignInUrl?: ((args: { url: string }) => boolean) | undefined;
};

/**
 * Opaque origins such as file:, data: and javascript: all serialize as "null".
 * That shared string cannot prove two pages have the same origin.
 */
function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

// Credentials do not contribute to an origin and must never travel in a browser handoff.
function hasCredentials(url: URL | null): boolean {
  return Boolean(url?.username || url?.password);
}

function parseCredentialFreeUrl(raw: string): URL | null {
  const url = parseUrl(raw);
  return hasCredentials(url) ? null : url;
}

function parseOrigin(raw: string): string | null {
  const origin = parseCredentialFreeUrl(raw)?.origin;
  return origin === undefined || origin === "null" ? null : origin;
}

/** Compare parsed, non-opaque origins; malformed URLs fail closed. @complexity O(n) in URL lengths. */
function isSameOrigin({ candidate, reference }: { candidate: string; reference: string }): boolean {
  const origin = parseOrigin(candidate);
  return origin !== null && origin === parseOrigin(reference);
}

/** Admit only parseable HTTP and HTTPS browser URLs. @complexity O(n) in URL length.
 * Credentials must stay out of the browser handoff. */
function isExternalBrowserUrl({ raw }: { raw: string }): boolean {
  const protocol = parseCredentialFreeUrl(raw)?.protocol;
  return protocol === "http:" || protocol === "https:";
}

function customSchemeOrigin(raw: string): string | null {
  try {
    const url = new URL(raw);
    // Opaque URLs share "null". Only a hierarchical custom scheme with a host is eligible.
    if (url.origin !== "null" || !url.host || url.username || url.password) return null;
    if (["file:", "data:", "javascript:", "blob:", "about:"].includes(url.protocol)) return null;
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

function trustedCustomOrigin(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const origin = customSchemeOrigin(raw);
  // Configuration describes an origin, so paths, queries and fragments are refused.
  return raw === origin || raw === origin + "/" ? origin : null;
}

/** True when the URL belongs to the single configured custom-scheme origin. */
function isTrustedCustomUrl({ url, customOrigin }: { url: string; customOrigin: string | null }): boolean {
  return customOrigin !== null && customSchemeOrigin(url) === customOrigin;
}

function devServerOriginOf(raw: string | undefined): string | undefined {
  const url = raw === undefined ? null : parseUrl(raw);
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username || url.password || url.href !== `${url.origin}/`) return undefined;
  return url.origin;
}

/**
 * Pin checks to the window creation origin, never its current location. Server-side 30x
 * redirects do not emit will-navigate, so will-redirect closes that bypass too. Only main
 * frames inherit the window preload; a cross-origin subframe is outside this boundary unless
 * externalNavigation is "deny", which also guards subframes through will-frame-navigate.
 */
/** Register popup, navigation and redirect boundaries against the initial app origin. @complexity O(1) registration; O(n) per URL. */
function installAppWindowNavigationPolicy({ contents, ...options }: AppWindowPolicyOptions & { contents: NavigableContents }): void {
  const customOrigin = trustedCustomOrigin(options.trustedCustomSchemeOrigin);
  installNavigationBoundary({
    ...options,
    contents,
    isInApp: (url) => isSameOrigin({ candidate: url, reference: options.appOrigin }) || isTrustedCustomUrl({ url, customOrigin }),
  });
}

/**
 * A renderer page CSP belongs to that document; replacing it with another local or remote
 * page does not carry the CSP along, but can retain the privileged preload. file: origins
 * are opaque, so this boundary compares the complete renderer URL rather than its origin.
 */
/** Allow only the renderer file itself, ignoring query and fragment. Foreign web URLs open externally. @complexity O(1) registration; O(n) per URL. */
function installRendererNavigationPolicy({ rendererFileUrl, ...options }: WindowPolicyOptions & { contents: NavigableContents; rendererFileUrl: string }): void {
  const renderer = withoutQueryOrHash(rendererFileUrl);
  const customOrigin = trustedCustomOrigin(options.trustedCustomSchemeOrigin);
  installNavigationBoundary({
    ...options,
    isInApp: (url) => (renderer !== null && withoutQueryOrHash(url) === renderer) || isTrustedCustomUrl({ url, customOrigin }),
  });
}

function installNavigationBoundary({
  contents, isInApp, externalNavigation, openExternal, devServerOrigin, isExternalSignInUrl, popupPolicy,
}: WindowPolicyOptions & {
  contents: NavigableContents;
  isInApp: (url: string) => boolean;
  isExternalSignInUrl?: AppWindowPolicyOptions["isExternalSignInUrl"];
}): void {
  const devOrigin = devServerOriginOf(devServerOrigin);
  const allows = (raw: string) => {
    const url = parseCredentialFreeUrl(raw);
    if (url === null || isExternalSignInUrl?.({ url: raw }) === true) return false;
    return isInApp(raw) || (devOrigin === url.origin && (url.protocol === "http:" || url.protocol === "https:"));
  };
  const handOff = (url: string) => {
    if (externalNavigation !== "deny" && isExternalBrowserUrl({ raw: url })) openExternal({ url });
  };

  registerWindowOpen({ contents, handler: ({ url }) => {
    // Deny before origin admission and before any external handoff.
    if (popupPolicy === "deny") return { action: "deny" };
    if (allows(url)) return { action: "allow" };
    handOff(url);
    return { action: "deny" };
  } });

  const guard = (event: NavigationEvent, url: string, isMainFrame: boolean) => {
    // The embedding policy can admit external previews, but credentials stay inside the boundary.
    if (!isMainFrame && hasCredentials(parseUrl(url))) {
      event.preventDefault();
      return;
    }
    // Preview frames follow the embedding page's policy by default. Even in deny mode,
    // blank and srcdoc frames must be able to load their inline documents.
    if (!isMainFrame && (externalNavigation !== "deny" || /^about:(?:blank|srcdoc)(?:[?#]|$)/u.test(url))) return;
    if (allows(url)) return;
    event.preventDefault();
    if (isMainFrame) handOff(url);
  };
  const onFrameNavigate = (details: FrameNavigationEvent) => {
    // Electron also emits will-navigate for the main frame. Handle it there once.
    if (!details.isMainFrame) guard(details, details.url, false);
  };
  const onRedirect = (details: FrameNavigationEvent) => guard(details, details.url, details.isMainFrame);
  if (isNativeContents(contents)) {
    contents.on("will-navigate", (event, url) => guard(event, event.url ?? url, true));
    contents.on("will-frame-navigate", onFrameNavigate);
    contents.on("will-redirect", onRedirect);
  } else {
    contents.on({ event: "will-navigate", listener: ({ event, url }) => guard(event, url, true) });
    contents.on({ event: "will-frame-navigate", listener: onFrameNavigate });
    contents.on({ event: "will-redirect", listener: onRedirect });
  }
}

interface GuestWindowOpenOptions {

  // Keep supervised pages separate from other browser links so the host trust decision
  // stays visible; supervised URLs already satisfy the HTTP(S) browser scheme rule.
  // Apply the same credential and scheme checks before handing off either kind of link.
  isSupervisedGuestUrl: (args: { url: string }) => boolean;
  allowExternalUrl?: (args: { url: string }) => boolean;

  openExternal: (args: { url: string }) => void;
}

/**
 * There is no second guest in which to open a popup. Forwarding only supervised URLs
 * previously swallowed external sign-in links, so other HTTP(S) links also go to the OS.
 * A thrown handoff can blank the guest window; failure must still return a denial.
 */
/** Deny every in-guest popup; forward permitted browser links through the supplied host port. Failed handoffs still deny. @complexity O(1) registration. */
function installGuestWindowOpenPolicy({ contents, ...options }: GuestWindowOpenOptions & { contents: WindowOpenContents }): void {
  registerWindowOpen({ contents, handler: ({ url }) => {
    try {
      // The predicate can narrow the browser destination set after the credential and scheme checks.
      if (isExternalBrowserUrl({ raw: url }) && options.allowExternalUrl?.({ url }) !== false) {
        options.openExternal({ url });
      }
    // A browser handoff failure must not escape the guest callback and blank its window.
    } catch {
      // A throwing host filter also leaves the guest intact and returns a denial.
    }
    return { action: "deny" };
  } });
}

interface ShellPages {
  isSupervisedSite: (args: { url: string }) => boolean;
  rendererFileUrl: string;
}

function withoutQueryOrHash(raw: string): string | null {
  const url = parseCredentialFreeUrl(raw);
  if (url === null) return null;
  url.search = "";
  url.hash = "";
  return url.href;
}

/**
 * This is the sender boundary for privileged host IPC. Exact renderer matching keeps
 * opaque file origins from trusting unrelated local pages; attach URLs use parsed origins.
 * Malformed URL comparisons return false instead of throwing from the sender check.
 */
/** Trust supervised pages, the optional attach origin or the exact renderer file for host IPC. @complexity O(n) in URL length. */
function isShellPageUrl({ raw, pages }: { raw: string; pages: ShellPages }, { attachUrl }: { attachUrl?: string | undefined } = {}): boolean {
  // A supervised page still needs a parseable URL without credentials before using host IPC.
  if (parseCredentialFreeUrl(raw) === null) return false;
  if (pages.isSupervisedSite({ url: raw })) return true;
  if (attachUrl && isSameOrigin({ candidate: raw, reference: attachUrl })) return true;
  const page = withoutQueryOrHash(raw);
  return page !== null && page === withoutQueryOrHash(pages.rendererFileUrl);
}

export {
  isSameOrigin,
  isExternalBrowserUrl,
  installAppWindowNavigationPolicy,
  installGuestWindowOpenPolicy,
  installRendererNavigationPolicy,
  isShellPageUrl,
};
export type { NavigableContents, ElectronNavigableContents, AppWindowPolicyOptions, GuestWindowOpenOptions, WindowOpenResponse, ShellPages };
