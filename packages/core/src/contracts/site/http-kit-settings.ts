/**
 * @file The settings-route error mapping a host hands the settings HTTP adapter.
 *
 * Shared by the settings HTTP writer and its host-provided mappings.
 */

export interface SettingsErrorMapping {
  readonly matches: (error: unknown) => boolean; readonly status: number; readonly code: string;
}
