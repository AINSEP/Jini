import { orFallback } from '@jini-ai/core/errors/idioms';
import { stat } from 'node:fs/promises';
import type { OpenFolderDialogOptions, ShellPort } from '../shell.js';
import type { ElectronAppLike, ElectronDialogLike } from './electron-surfaces.js';

export interface ElectronShellSurfaces {
  app: ElectronAppLike;
  dialog: ElectronDialogLike;
}

export function createElectronShellPort(surfaces: ElectronShellSurfaces): ShellPort {
  return {
    // Electron main has full `node:fs` access — this matches `sidecar.ts`'s own precedent of
    // calling `node:fs/promises` directly rather than adding a new structural Electron surface
    // for a capability Electron's own main process didn't need mediating in the first place.
    async dirExists({ path }: { path: string }): Promise<boolean> {
      return orFallback({ work: async () => {
        const info = await stat(path);
        return info.isDirectory();
      }, fallback: false, step: 'Check Electron directory' });
    },
    async recentDirs(): Promise<string[]> {
      return surfaces.app.getRecentDocuments();
    },
    async openFolderDialog(_requiredArgs: Record<string, never>, options?: OpenFolderDialogOptions): Promise<string | null> {
      const result = await surfaces.dialog.showOpenDialog({}, {
        properties: ['openDirectory'],
        ...(options?.defaultPath !== undefined ? { defaultPath: options.defaultPath } : {}),
      });
      // One check covers both "nothing chosen" shapes; the former `filePaths[0] ?? null` fallback
      // after a separate length check could never apply.
      const [chosen] = result.filePaths;
      return result.canceled || chosen === undefined ? null : chosen;
    },
  };
}
