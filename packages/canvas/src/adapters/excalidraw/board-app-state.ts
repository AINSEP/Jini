import type { ExcalidrawInitialDataState } from './types.js';

export type BoardAppState = NonNullable<ExcalidrawInitialDataState['appState']>;

/** Leave the editor's grid and object snapping preferences alone unless explicitly set. */
export const defaultBoardAppState: BoardAppState = {};

export function boardAppState(initialAppState?: BoardAppState | null): BoardAppState {
  return { ...defaultBoardAppState, ...initialAppState };
}
