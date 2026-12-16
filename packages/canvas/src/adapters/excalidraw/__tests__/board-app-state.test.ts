import { expect, it } from 'vitest';
import { boardAppState, defaultBoardAppState } from '../board-app-state.js';

it('enables object snapping and the grid unless the host overrides a key', () => {
  expect(boardAppState()).toEqual({ gridModeEnabled: true, objectsSnapModeEnabled: true });
  expect(boardAppState({ gridModeEnabled: false, gridSize: 40 })).toEqual({
    gridModeEnabled: false, objectsSnapModeEnabled: true, gridSize: 40,
  });
  expect(boardAppState(null)).toEqual({ gridModeEnabled: true, objectsSnapModeEnabled: true });
  expect(defaultBoardAppState).toEqual({ gridModeEnabled: true, objectsSnapModeEnabled: true });
});
