import type { ComputerUseProviderOption, ComputerUseCapabilities } from './contracts.js';
import type { ComputerAuditPort } from './audit.js';
import type { ComputerUseDriver } from './driver.js';
import type { ComputerControls } from './session-state.js';
import type { ComputerTool } from './tools.js';

/** The saved provider choice. */
export interface ComputerSettingsPort {
  load(): string | undefined;
  save(provider: string): void;
}

export type ComputerProviderEntry = ComputerUseProviderOption & { capabilities: ComputerUseCapabilities };

/** Everything the headless service needs from its host. */
export interface ComputerUsePorts {
  enabled(): boolean;
  changed(): void;
  activeChanged(active: boolean): void;
  /** Called once per app when a control session starts. */
  granted(appName: string): void;
  /**
   * Wraps an operation on a granted app whenever `run` received a `caller`. The host decides which callers
   * need a check (typically only an AI agent) and calls `run` directly for the others.
   */
  authorize<T>(input: { app: string; operation: ComputerTool; caller: unknown }, run: () => Promise<T>): Promise<T>;
  /** Absent on a host without native controls: no session can start there. */
  controls?: ComputerControls | undefined;
  audit: ComputerAuditPort;
  settings: ComputerSettingsPort;
  openProvider(entry: ComputerProviderEntry): Promise<ComputerUseDriver>;
}
