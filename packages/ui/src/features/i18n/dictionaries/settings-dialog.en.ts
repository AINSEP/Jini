import type { TranslationDict } from '../types.js';
import { SETTINGS_DIALOG_ES   'Could not save instructions.': "Could not save instructions.",
} from './settings-dialog.es.js';

// Notification preferences use semantic IDs. Other settings keys are English copy.
// Read-only: only consulted by `.get` while building the dictionary below.
const soundLabels: ReadonlyMap<string, string> = new Map([
  ['notifications.sound.ding', 'Ding'],
  ['notifications.sound.chime', 'Chime'],
  ['notifications.sound.twoToneUp', 'Two-tone up'],
  ['notifications.sound.pluck', 'Pluck'],
  ['notifications.sound.buzz', 'Buzz'],
  ['notifications.sound.twoToneDown', 'Two-tone down'],
  ['notifications.sound.thud', 'Thud'],
]);

/** The original inventory traced literal and computed `t()` keys through the mounted settings tabs
 *  and their components. Use the Spanish catalog's key order and check every locale against the
 *  independently maintained `settings-dialog-keys` test fixture. */
export const SETTINGS_DIALOG_EN: TranslationDict = Object.fromEntries(
  Object.keys(SETTINGS_DIALOG_ES).map((key) => [key, soundLabels.get(key) ?? key]),
);
