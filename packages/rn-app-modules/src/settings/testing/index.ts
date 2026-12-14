/**
 * @file Synthetic fixtures for previews and contract tests.
 *
 * No production adapter, credential or network call exists in this entry.
 */
export {
  createFakeSettingsHost, SYNTHETIC_SETTINGS_PERMISSIONS, type FakeSettingsHost,
} from './fake-host.js';
export {
  createSyntheticSettingsClock, createSyntheticSettingsIdGenerator, SYNTHETIC_SETTINGS_DEFINITION,
  SYNTHETIC_SETTINGS_KEY, SYNTHETIC_SETTINGS_NAMESPACE, SYNTHETIC_SETTINGS_NOW, SYNTHETIC_SETTINGS_SCOPE,
  type SyntheticSettingsClock,
} from './synthetic.js';
export {
  createSyntheticSettingsFixture,
  type SyntheticSettingsFixture, type SyntheticSettingsFixtureOptions, type SyntheticSettingsScopeChoice,
} from './fixture.js';
