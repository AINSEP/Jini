import { contextBridge, ipcRenderer } from "electron";
import { exposeSpeechBridge } from "./speech-bridge.js";

/** Bind only availability and transcription to the host's chosen context-isolated global. */
export function exposeNativeSpeechBridge({ channelNamespace, globalName }: {
  channelNamespace: string;
  globalName: string;
}): void {
  // The host bundles this into its CommonJS preload. Electron must be its only runtime require.
  exposeSpeechBridge({
    channelNamespace, globalName,
    contextBridge: { exposeInMainWorld: ({ name, bridge }) => contextBridge.exposeInMainWorld(name, bridge) },
    ipcRenderer: { invoke: ({ channel }, { args = [] } = {}) => ipcRenderer.invoke(channel, ...args) },
  });
}
