import type { BoardSceneController, BoardSceneElement } from './ports.js';

export function fitOnGrowth({ scene, previous, controller }: {
  scene: readonly BoardSceneElement[]; previous: readonly BoardSceneElement[]; controller: BoardSceneController;
}): void {
  const ids = new Set(previous.filter(row => row.kind === 'screen').map(row => row.id));
  if (scene.some(row => row.kind === 'screen' && !ids.has(row.id))) controller.fit({ scene });
}
