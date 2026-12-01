/** Native folder picking, recent locations and directory checks. Tauri has no recent-documents API. */
export interface OpenFolderDialogOptions {
  readonly defaultPath?: string;
}

export interface ShellPort {
  /** True if `path` exists on the local filesystem and is a directory; `false` for a missing path, a non-directory (a file), or any other stat failure. Never throws. */
  dirExists({ path }: { path: string }): Promise<boolean>;
  /** Host-tracked recently-opened locations, most-recent first. Electron backs this with `app.getRecentDocuments()`; Tauri has no equivalent (see module doc) and rejects with `NotImplementedError`. */
  recentDirs(): Promise<string[]>;
  /** Opens a native "choose a folder" dialog. Resolves to the chosen absolute path, or `null` if the user canceled. */
  openFolderDialog(requiredArgs: Record<string, never>, options?: OpenFolderDialogOptions): Promise<string | null>;
}
