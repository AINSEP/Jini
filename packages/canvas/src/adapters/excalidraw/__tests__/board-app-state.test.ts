import { expect, it } from 'vitest';
import { boardAppState, defaultBoardAppState } from '../board-app-state.js';

it('leaves existing board preferences alone and respects independent host settings', () => {
  expect(boardAppState()).toEqual({});
  expect(boardAppState(null)).toEqual({});
  expect(defaultBoardAppState).toEqual({});
  expect(boardAppState({ gridModeEnabled: false, gridSize: 40 })).toEqual({
    gridModeEnabled: false, gridSize: 40,
  });
  expect(boardAppState({ objectsSnapModeEnabled: true })).toEqual({ objectsSnapModeEnabled: true });
  expect(boardAppState({ gridModeEnabled: true, objectsSnapModeEnabled: false })).toEqual({
    gridModeEnabled: true, objectsSnapModeEnabled: false,
  });
});
