import type { ScreenEntry } from '../screens.js';

export const openUI: ScreenEntry = {
  id: 'openui',
  version: '1',
  async load() {
    // react-lang checks this flag at module evaluation, before importing the CDN loader.
    Reflect.set(globalThis, Symbol.for("openui.devtools.autoMount"), true);
    const { Screen, instructions } = await import('./engine.js');
    return { id: openUI.id, version: openUI.version, Screen, instructions };
  },
};
