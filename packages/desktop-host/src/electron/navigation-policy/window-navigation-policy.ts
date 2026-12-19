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
  url?: string;
  preventDefault(): void;
}

interface FrameNavigationEvent extends NavigationEvent {
  url: string;
  isMainFrame: boolean;
}

/** Native WebContents methods keep Electron's positional callback registration ABI. */
interface ElectronNavigableContents {
  setWindowOpenHandler(handler: (details: WindowOpenDetails) => WindowOpenResponse): void;
  on(event: "will-navigate", listener: (event: NavigationEvent, url: string) => void): unknown;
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

interface NavigationRouting {
  /** Deny native popup creation, including same-origin URLs. */
  popups?: "same-origin" | "deny";
  /** In deny mode, also enforce the in-app policy on sub-frame navigation. */
  externalNavigation?: "open" | "deny";
  openExternal: (args: { url: string }) => void;
}

interface AppWindowPolicyOptions extends NavigationRouting {

  appOrigin: string;

  /**
   * Sign-in pages always open in the user's default browser, never an in-app window. Checked
   * before the same-origin allowance, so an app-origin sign-in link is handed off too. Absent:
   * behavior is unchanged.
   */
  isExternalSignInUrl?: ((args: { url: string }) => boolean) | undefined;
}

/**
 * Opaque origins such as file:, data: and javascript: all serialize as "null".
 * That shared string cannot prove two pages have the same origin.
 */
function parseOrigin(raw: string): string | null {
  const origin = parseCredentialFreeUrl(raw)?.origin;
  return origin && origin !== "null" ? origin : null;
}

function parseCredentialFreeUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    // Userinfo can disguise the actual destination and must stay out of the browser handoff.
    return url.username || url.password ? null : url;
  } catch {
    // A malformed URL cannot establish origin or qualify for handoff.
    return null;
  }
}

/** Compare parsed, non-opaque origins; malformed URLs fail closed. @complexity O(n) in URL lengths. */
function isSameOrigin({ candidate, reference }: { candidate: string; reference: string }): boolean {
  const origin = parseOrigin(candidate);
  return origin !== null && origin === parseOrigin(reference);
}

/** Admit only parseable HTTP and HTTPS browser URLs. @complexity O(n) in URL length. */
function isExternalBrowserUrl({ raw }: { raw: string }): boolean {
  const protocol = parseCredentialFreeUrl(raw)?.protocol;
  return protocol === "http:" || protocol === "https:";
}

/**
 * Pin checks to the window creation origin, never its current location. Server-side 30x
 * redirects do not emit will-navigate, so will-redirect closes that bypass too. Only main
 * frames inherit the window preload; a cross-origin subframe is outside this boundary.
 * Hosts that select deny mode also apply the origin policy to embedded frames.
 */
/** Register popup, navigation and main-frame redirect boundaries against the initial app origin. @complexity O(1) registration; O(n) per URL. */
function installAppWindowNavigationPolicy({ contents, ...options }: AppWindowPolicyOptions & { contents: NavigableContents }): void {
  const { isExternalSignInUrl } = options;
  installNavigationBoundary({
    contents,
    isInApp: (url) => isExternalSignInUrl?.({ url }) !== true && isSameOrigin({ candidate: url, reference: options.appOrigin }),
    ...options,
  });
}

/**
 * A renderer page CSP belongs to that document; replacing it with another local or remote
 * page does not carry the CSP along, but can retain the privileged preload. file: origins
 * are opaque, so this boundary compares the complete renderer URL rather than its origin.
 */
/** Allow only the renderer file itself, ignoring query and fragment. Foreign web URLs open externally. @complexity O(1) registration; O(n) per URL. */
function installRendererNavigationPolicy({ contents, ...options }: NavigationRouting & { contents: NavigableContents; rendererFileUrl: string }): void {
  const renderer = withoutQueryOrHash(options.rendererFileUrl);
  installNavigationBoundary({ contents, ...options, isInApp: (url) => renderer !== null && withoutQueryOrHash(url) === renderer });
}

function installNavigationBoundary({ contents, isInApp, openExternal, popups, externalNavigation }: NavigationRouting & { contents: NavigableContents; isInApp: (url: string) => boolean }): void {
  const handOff = (url: string) => {
    // The OS only receives URLs the host allows and the browser can safely interpret.
    if (externalNavigation !== "deny" && isExternalBrowserUrl({ raw: url })) openExternal({ url });
  };

  registerWindowOpen({ contents, handler: ({ url }) => {
    // A denied same-origin popup stays closed without turning into a browser launch.
    if (isInApp(url)) return { action: popups === "deny" ? "deny" : "allow" };
    handOff(url);
    return { action: "deny" };
  } });

  const onNavigate = (event: NavigationEvent, url: string) => {
    // Trusted navigation remains in the original window.
    if (isInApp(url)) return;
    event.preventDefault();
    handOff(url);
  };

  const onSubframe = (details: FrameNavigationEvent) => {
    // Inline documents are needed even when the host restricts embedded network navigation.
    if (/^about:(?:blank|srcdoc)(?:[?#]|$)/u.test(details.url)) return;
    // Default mode preserves embeds, but userinfo is refused in either mode.
    if (parseCredentialFreeUrl(details.url) && (externalNavigation !== "deny" || isInApp(details.url))) return;
    details.preventDefault();
  };

  const onFrameNavigate = (details: FrameNavigationEvent) => {
    // Main frames also emit will-navigate, which owns the external handoff.
    if (!details.isMainFrame) onSubframe(details);
  };
  const onRedirect = (details: FrameNavigationEvent) => {
    // Redirects can reach either frame without a separate will-navigate event.
    if (details.isMainFrame) onNavigate(details, details.url);
    else onSubframe(details);
  };
  // Preserve the registration ABI of both Electron and older host adapters.
  if (isNativeContents(contents)) {
    contents.on("will-navigate", (event, url) => onNavigate(event, event.url ?? url));
    contents.on("will-frame-navigate", onFrameNavigate);
    contents.on("will-redirect", onRedirect);
  } else {
    contents.on({ event: "will-navigate", listener: ({ event, url }) => onNavigate(event, url) });
    contents.on({ event: "will-frame-navigate", listener: onFrameNavigate });
    contents.on({ event: "will-redirect", listener: onRedirect });
  }
}

interface GuestWindowOpenOptions {

  /** Existing host classification. All external links also pass browser URL safety checks. */
  isSupervisedGuestUrl: (args: { url: string }) => boolean;

  /** Optional filter for HTTP(S) links sent to the browser. */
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
      // A host predicate can further restrict browser URLs, but cannot bypass scheme or userinfo checks.
      if (isExternalBrowserUrl({ raw: url }) && options.allowExternalUrl?.({ url }) !== false) {
        options.openExternal({ url });
      }
    // A browser handoff failure must not escape the guest callback and blank its window.
    } catch {
      // A throwing host predicate must also return a denial.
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
  // Exact file matching requires a parseable URL without credentials.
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
  // The supervised predicate cannot bypass the credential boundary.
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
