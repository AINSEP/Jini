import type { ScreenEntry } from '../screens.js';

export const openUI: ScreenEntry = {
  id: 'openui',
  version: '1',
  async load() {
    const { Screen, instructions } = await import('./engine.js');
    return { id: openUI.id, version: openUI.version, Screen, instructions };
  },
};
