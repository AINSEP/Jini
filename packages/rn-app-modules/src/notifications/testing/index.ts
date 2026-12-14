/**
 * @file Synthetic fixtures and the in-memory store for previews and contract tests.
 *
 * No provider transport, credential or network call exists in this entry.
 */
export { createInMemoryNotificationsStore } from './memory-store.js';
export {
  createSyntheticClock, createSyntheticEventDigest, createSyntheticIdGenerator, createSyntheticTemplateSource,
  SYNTHETIC_NOTIFICATION_TEMPLATES, type SyntheticClock, type SyntheticTemplate,
} from './synthetic.js';
export {
  createSyntheticNotificationsFixture, SYNTHETIC_NOTIFICATION_SCOPE,
  type SyntheticNotificationsFixture, type SyntheticNotificationsFixtureOptions, type SyntheticScopeChoice,
} from './fixture.js';
