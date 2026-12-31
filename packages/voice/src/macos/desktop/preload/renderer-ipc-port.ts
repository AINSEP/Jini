/** What the preload bridges need of Electron's `ipcRenderer`, apart so that neither bridge imports the other for it. */
export interface SpeechRendererIpcPort {
  invoke(requiredArgs: { channel: string }, optionalArgs?: { args?: unknown[] }): Promise<unknown>;
  /** Listen for messages from the main process; returns the unsubscribe. Needed for live words. */
  on?(requiredArgs: { channel: string; listener: (payload: unknown) => void }): () => void;
}
