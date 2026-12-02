import { ShellError } from '../shell.js';
import type { ElectronShellLike } from './electron-surfaces.js';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { stat } from 'node:fs/promises';
import type { OpenFolderDialogOptions, ShellPort } from '../shell.js';
import type { ElectronAppLike, ElectronDialogLike } from './electron-surfaces.js';

export interface ElectronShellSurfaces {
  shell?: ElectronShellLike;
  app: ElectronAppLike;
  dialog: ElectronDialogLike;
}

export function createElectronShellPort(surfaces: ElectronShellSurfaces): ShellPort & Required<Pick<ShellPort, 'openExternal' | 'openPath'>> {
  return {
    async openExternal({ url }: { url: string }): Promise<void> {
      if (!surfaces.shell) throw new ShellError({ message: 'Native shell surface is required to open external URLs' });
      await surfaces.shell.openExternal({ url });
    },
    async openPath({ path }: { path: string }): Promise<void> {
      if (!surfaces.shell) throw new ShellError({ message: 'Native shell surface is required to open paths' });
      const errorMessage = await surfaces.shell.openPath({ path });
      if (errorMessage.length > 0) throw new ShellError({ message: errorMessage });
    },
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
