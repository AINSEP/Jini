/**
 * The completion-signal sound catalog: ids, labels, and defaults.
 *
 * Split out of `@jini-ai/ui`'s `utils/notifications.ts`, which is otherwise
 * browser-bound (it drives `AudioContext`, the `Notification` constructor, and
 * a service-worker registration). This half is plain data — a settings tab has
 * to name the choices to render them, and naming them requires no DOM at all.
 * Keeping the catalog here is what lets this package stay `runtime: universal`
 * while the player stays where the Web Audio API is available.
 *
 * `utils/notifications.ts` re-exports the public catalog, so existing imports
 * of it keep resolving unchanged.
 */

export type SoundId = string;

export interface SoundOption {
  id: SoundId;
  /** i18n key rather than a literal — the sound catalog has no fixed
   *  dictionary type to key into, so hosts translate these themselves. */
  labelKey: string;
}

/** Plain tone data shared by the universal catalog and browser player. */
export interface ToneSpec {
  freq: number;
  type: 'sine' | 'triangle' | 'square' | 'sawtooth';
  start: number;
  duration: number;
  gain: number;
  lowpass?: number;
}

// Insertion order preserves the picker order within each group. The browser imports
// this data; the universal entry never imports browser notification APIs.
export const SOUND_DEFINITIONS: Record<string, { labelKey: string; group: 'success' | 'failure'; tones: ToneSpec[] }> = {
  ding: { labelKey: 'notifications.sound.ding', group: 'success', tones: [
    { freq: 880, type: 'sine', start: 0, duration: 0.25, gain: 0.22 },
  ] },
  chime: { labelKey: 'notifications.sound.chime', group: 'success', tones: [
    { freq: 880, type: 'triangle', start: 0, duration: 0.4, gain: 0.18 },
    { freq: 1320, type: 'triangle', start: 0, duration: 0.4, gain: 0.12 },
  ] },
  'two-tone-up': { labelKey: 'notifications.sound.twoToneUp', group: 'success', tones: [
    { freq: 660, type: 'square', start: 0, duration: 0.08, gain: 0.16 },
    { freq: 990, type: 'square', start: 0.09, duration: 0.08, gain: 0.16 },
  ] },
  pluck: { labelKey: 'notifications.sound.pluck', group: 'success', tones: [
    { freq: 220, type: 'sawtooth', start: 0, duration: 0.15, gain: 0.22, lowpass: 1200 },
  ] },
  buzz: { labelKey: 'notifications.sound.buzz', group: 'failure', tones: [
    { freq: 165, type: 'square', start: 0, duration: 0.06, gain: 0.2 },
    { freq: 165, type: 'square', start: 0.1, duration: 0.06, gain: 0.2 },
    { freq: 165, type: 'square', start: 0.2, duration: 0.06, gain: 0.2 },
  ] },
  'two-tone-down': { labelKey: 'notifications.sound.twoToneDown', group: 'failure', tones: [
    { freq: 880, type: 'sine', start: 0, duration: 0.12, gain: 0.2 },
    { freq: 440, type: 'sine', start: 0.13, duration: 0.12, gain: 0.2 },
  ] },
  thud: { labelKey: 'notifications.sound.thud', group: 'failure', tones: [
    { freq: 80, type: 'sine', start: 0, duration: 0.12, gain: 0.32 },
  ] },
};

export const SUCCESS_SOUNDS: SoundOption[] = Object.entries(SOUND_DEFINITIONS)
  .filter(([, sound]) => sound.group === 'success')
  .map(([id, { labelKey }]) => ({ id, labelKey }));

export const FAILURE_SOUNDS: SoundOption[] = Object.entries(SOUND_DEFINITIONS)
  .filter(([, sound]) => sound.group === 'failure')
  .map(([id, { labelKey }]) => ({ id, labelKey }));

export const DEFAULT_SUCCESS_SOUND_ID: SoundId = 'ding';
export const DEFAULT_FAILURE_SOUND_ID: SoundId = 'buzz';
