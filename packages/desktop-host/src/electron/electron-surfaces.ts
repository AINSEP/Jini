/** Host-supplied Electron ports. Bind native SDK operations to the object-argument
 * contracts below; native modules no longer structurally satisfy these interfaces.
 * This package imports no Electron runtime and tests the bindings using its fakes.
 */

export interface ElectronAppLike {
  requestSingleInstanceLock(): boolean;
  quit(): void;
  on({ event, listener }: { event: 'second-instance'; listener: () => void }): void;
  /** Real Electron: `app.on('will-quit', listener)`. Bind it to have window storage saved before quit. */
  onWillQuit?({ listener }: { listener: () => void }): void;
  /** Real Electron: `app.on('before-quit', listener)`. Required by `beforeClose` and `beforeQuit`. */
  onBeforeQuit?({ listener }: { listener: (event: { preventDefault(): void }) => void }): void;
  /** Real Electron: the native `autoUpdater.on('before-quit-for-update', listener)`. Required by `beforeClose`. */
  onBeforeQuitForUpdate?({ listener }: { listener: () => void }): void;
  /** Real Electron: `app.getRecentDocuments()` — the OS-tracked recently-opened list (macOS Dock menu / Windows Jump List). Backs `ShellPort.recentDirs`. */
  getRecentDocuments(): string[];
}

export interface ElectronNavigationEvent {
  preventDefault(): void;
}

export interface ElectronBeforeRequestDetails {
  url: string;
  method?: string;
}

export type ElectronBeforeRequestCallback = (response: { cancel: boolean }) => void;

export interface ElectronWebRequestLike {
  onBeforeRequest({ listener }: { listener: ((args: { details: ElectronBeforeRequestDetails; callback: ElectronBeforeRequestCallback }) => void) | null }): void;
}

export interface ElectronSessionLike {
  webRequest: ElectronWebRequestLike;
  /** Real Electron: `session.flushStorageData()`. */
  flushStorageData?(): void;
  /** URL capture requires these native operations before a pooled session can be reused. */
  clearStorageData?(): Promise<void>;
  clearCache?(): Promise<void>;
  clearAuthCache?(): Promise<void>;
  closeAllConnections?(): Promise<void>;
}

export interface ElectronWebContentsLike {
  session: ElectronSessionLike;
  loadURL({ url }: { url: string }): Promise<void>;
  once({ event, listener }: { event: 'did-finish-load'; listener: () => void }): void;
  once({ event, listener }: { event: 'did-fail-load'; listener: (args: { event: unknown; errorCode: number; errorDescription: string }) => void }): void;
  on({ event, listener }: { event: 'will-navigate'; listener: (args: { event: ElectronNavigationEvent; url: string }) => void }): void;
  printToPDF(options: Record<string, unknown>): Promise<Buffer>;
  capturePage(requiredArgs: Record<string, never>, optionalArgs?: { rect?: { x: number; y: number; width: number; height: number } | undefined }): Promise<{ toPNG(): Buffer }>;
  /** Optional capabilities required by URL capture, unused by ordinary host windows. */
  getURL?(): string;
  /** Real Electron: `webContents.isCrashed()`. */
  isCrashed?(): boolean;
  /** Bind webContents.on('will-prevent-unload', listener). */
  onWillPreventUnload?({ listener }: { listener: (event: { preventDefault(): void }) => void }): void;
  /** Real Electron: `webContents.on('render-process-gone', listener)`. */
  onRenderProcessGone?({ listener }: { listener: () => void }): void;
  getTitle?(): string;
  executeJavaScript?(expression: string): Promise<unknown>;
  debugger?: {
    attach(version: string): void;
    sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>;
  };
}

export interface ElectronBrowserWindowLike {
  readonly webContents: ElectronWebContentsLike;
  loadURL({ url }: { url: string }): Promise<void>;
  show(): void;
  hide(): void;
  focus(): void;
  close(): void;
  destroy(): void;
  isDestroyed(): boolean;
  on({ event, listener }: { event: 'closed'; listener: () => void }): void;
  /** Real Electron: `window.on('close', listener)`. Required by `beforeClose`. */
  onClose?({ listener }: { listener: (event: { preventDefault(): void }) => void }): void;
}

export interface ElectronBrowserWindowOptions {
  show?: boolean;
  useContentSize?: boolean;
  width?: number;
  height?: number;
  webPreferences?: { javascript?: boolean; [key: string]: unknown };
}

export type ElectronBrowserWindowFactory = (requiredArgs: Record<string, never>, optionalArgs?: ElectronBrowserWindowOptions) => ElectronBrowserWindowLike;

export interface ElectronProtocolPrivileges {
  standard?: boolean;
  secure?: boolean;
  corsEnabled?: boolean;
  supportFetchAPI?: boolean;
  stream?: boolean;
}

export interface ElectronProtocolLike {
  registerSchemesAsPrivileged({ schemes }: { schemes: Array<{ scheme: string; privileges: ElectronProtocolPrivileges }> }): void;
  handle({ scheme, handler }: { scheme: string; handler: (args: { request: Request }) => Promise<Response> }): void;
}

export interface ElectronShellLike {
  /** Resolves to the empty string on success, an error message otherwise — matches Electron's real `shell.openPath` contract. */
  openPath({ path }: { path: string }): Promise<string>;
  openExternal({ url }: { url: string }): Promise<void>;
}

export interface ElectronOpenDialogOptions {
  readonly properties?: readonly string[];
  readonly defaultPath?: string;
}

export interface ElectronOpenDialogResult {
  readonly canceled: boolean;
  readonly filePaths: readonly string[];
}

/** Structural subset of Electron's real `dialog` module this package's Tauri-sibling `ShellPort.openFolderDialog` backs. Matches `dialog.showOpenDialog`'s real documented contract (`canceled`/`filePaths`). */
export interface ElectronDialogLike {
  showOpenDialog(requiredArgs: Record<string, never>, optionalArgs?: ElectronOpenDialogOptions): Promise<ElectronOpenDialogResult>;
}
