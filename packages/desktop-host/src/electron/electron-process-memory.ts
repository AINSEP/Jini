/** Memory subset of Electron's app.getAppMetrics(); native values are in KiB. */
export interface ElectronProcessMemory {
  pid: number;
  memory: { privateBytes?: number; workingSetSize: number };
}
