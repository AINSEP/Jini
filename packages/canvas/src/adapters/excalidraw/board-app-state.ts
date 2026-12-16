import type { ExcalidrawInitialDataState } from './types.js';

export type BoardAppState = NonNullable<ExcalidrawInitialDataState['appState']>;

/** Object snapping draws smart guides with gap distances; the layout grid anchors them. */
export const defaultBoardAppState: BoardAppState = { gridModeEnabled: true, objectsSnapModeEnabled: true };

/** Keep the smart-guide defaults unless the host explicitly overrides a key. */
export function boardAppState(initialAppState?: BoardAppState | null): BoardAppState {
  return { ...defaultBoardAppState, ...initialAppState };
}
