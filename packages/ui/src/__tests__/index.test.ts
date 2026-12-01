import { describe, expect, it } from 'vitest';
import * as barrel from '../index.js';
import * as i18n from '../features/i18n/index.js';
import * as connectors from '../features/connectors/index.js';
import * as viewerShell from '../features/viewer-shell/index.js';
import * as settingsDialog from '../features/settings/dialog/index.js';
import * as settingsNotifications from '../features/notifications/index.js';
import * as settingsLanguage from '../features/language/react/components/LanguageTab.js';
import { InstructionsTab } from '../features/instructions/react/components/InstructionsTab.js';
import * as settingsPrivacy from '../features/privacy/index.js';
import { IntegrationsTab } from '../features/integrations/react/components/IntegrationsTab.js';
import * as settingsExecution from '../features/execution/index.js';
import * as settingsMediaProviders from '../features/media-providers/index.js';
import * as memory from '../features/memory/index.js';
import * as folderPathDrop from '../features/folder-path-drop/index.js';

// Feature tests can pass through direct imports even when the package barrel
// omits the feature. Add each new public feature to this map so its exports
// are checked through the same barrel consumers use.
const featureModules: Record<string, object> = {
  'features/i18n': i18n,
  'features/connectors': connectors,
  'features/viewer-shell': viewerShell,
  'features/settings/dialog': settingsDialog,
  'features/notifications': settingsNotifications,
  'features/language': settingsLanguage,
  'features/instructions': { InstructionsTab },
  'features/privacy': settingsPrivacy,
  'features/integrations': { IntegrationsTab },
  'features/execution': settingsExecution,
  'features/media-providers': settingsMediaProviders,
  'features/memory': memory,
  'features/folder-path-drop': folderPathDrop,
};

describe('package barrel (src/index.ts)', () => {
  it('checks a non-empty set of feature modules (sanity check on the map above)', () => {
    expect(Object.keys(featureModules).length).toBeGreaterThan(0);
  });

  it('re-exports every value export from every tracked features/**/index.ts', () => {
    const missing: string[] = [];
    for (const [path, mod] of Object.entries(featureModules)) {
      for (const exportName of Object.keys(mod)) {
        if (!(exportName in barrel)) {
          missing.push(`${exportName} (from ${path})`);
        }
      }
    }
    expect(missing, 'exports present in a feature module but missing from the package barrel').toEqual([]);
  });
});
