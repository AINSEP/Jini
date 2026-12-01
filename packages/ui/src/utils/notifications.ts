/**
 * Desktop notification + short synthesized sound-cue system for
 * "long-running task finished" style completion signals.
 *
 * Origin: `utils/notifications.ts`. Genericized for the shared catalog (see
 * `archived UI provenance ledger`):
 *   - `labelKey: keyof Dict` (OD's fixed translation dictionary type)
 *     widened to a plain `string` — this package's i18n feature has no
 *     fixed `Dict` shape for a sound catalog to key into.
 */
import type { SoundId } from '../features/notifications/notifications-catalog.js';

type AudioCtxCtor = typeof AudioContext;
type NotificationOptionsWithBrowserExtensions = NotificationOptions & {
  renotify?: boolean;
};

let ctx: AudioContext | null = null;
const activeNotifications = new Set<Notification>();

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor: AudioCtxCtor | undefined =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtxCtor }).webkitAudioContext;
  if (!Ctor) return null;
  if (!ctx) {
    try {
      ctx = new Ctor();
    } catch {
      return null;
    }
  }
  if (ctx && ctx.state === 'suspended') {
    void ctx.resume().catch(() => {
      // Autoplay policy can refuse — fall through silently. The next
      // user-gesture-driven call will retry.
    });
  }
  return ctx;
}

interface ToneSpec {
  freq: number;
  type: OscillatorType;
  start: number;
  duration: number;
  // Every real SOUND_TONES entry (this type's only caller) always
  // supplies an explicit gain, so this is required rather than optional
  // with a fallback — an unreachable-by-any-real-caller default is dead
  // code, not real API surface (see archived UI provenance ledger).
  gain: number;
  /** Optional lowpass cutoff applied via a BiquadFilter for plucky textures. */
  lowpass?: number;
}

function playTones({ context: c, tones }: { context: AudioContext; tones: ToneSpec[] }): void {
  const now = c.currentTime;
  for (const tone of tones) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = tone.type;
    osc.frequency.value = tone.freq;
    const peak = tone.gain;
    const startAt = now + tone.start;
    const endAt = startAt + tone.duration;
    // Short attack to avoid clicks; exponential-ish decay via a linear
    // ramp to near-zero (exponentialRamp can't reach exactly 0).
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.linearRampToValueAtTime(peak, startAt + Math.min(0.005, tone.duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, endAt);

    let last: AudioNode = osc;
    if (tone.lowpass) {
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = tone.lowpass;
      osc.connect(lp);
      last = lp;
    }
    last.connect(gain);
    gain.connect(c.destination);
    osc.start(startAt);
    osc.stop(endAt + 0.02);
  }
}

const SOUND_TONES: Record<SoundId, ToneSpec[]> = {
  ding: [{ freq: 880, type: 'sine', start: 0, duration: 0.25, gain: 0.22 }],
  chime: [
    { freq: 880, type: 'triangle', start: 0, duration: 0.4, gain: 0.18 },
    { freq: 1320, type: 'triangle', start: 0, duration: 0.4, gain: 0.12 },
  ],
  'two-tone-up': [
    { freq: 660, type: 'square', start: 0, duration: 0.08, gain: 0.16 },
    { freq: 990, type: 'square', start: 0.09, duration: 0.08, gain: 0.16 },
  ],
  pluck: [{ freq: 220, type: 'sawtooth', start: 0, duration: 0.15, gain: 0.22, lowpass: 1200 }],
  buzz: [
    { freq: 165, type: 'square', start: 0, duration: 0.06, gain: 0.2 },
    { freq: 165, type: 'square', start: 0.1, duration: 0.06, gain: 0.2 },
    { freq: 165, type: 'square', start: 0.2, duration: 0.06, gain: 0.2 },
  ],
  'two-tone-down': [
    { freq: 880, type: 'sine', start: 0, duration: 0.12, gain: 0.2 },
    { freq: 440, type: 'sine', start: 0.13, duration: 0.12, gain: 0.2 },
  ],
  thud: [{ freq: 80, type: 'sine', start: 0, duration: 0.12, gain: 0.32 }],
};

/** Plays a registered sound id. No-ops silently on any failure (never throws into UI code). */
export function playSound({ id }: { id: SoundId }, _optional: Record<string, never> = {}): void {
  const c = getCtx();
  if (!c) return;
  const tones = SOUND_TONES[id];
  if (!tones) return;
  try {
    playTones({ context: c, tones });
  } catch {
    // A node creation/connection failure should never throw out to UI code.
  }
}

export function notificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

export async function requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return 'denied';
  }
}

export interface CompletionNotificationOpts {
  status: 'succeeded' | 'failed';
  title: string;
  body: string;
}

export type CompletionNotificationResult = 'shown' | 'unsupported' | 'permission-denied' | 'failed';

function notificationOptionsFor(opts: CompletionNotificationOpts): NotificationOptionsWithBrowserExtensions {
  const tag = `task-${opts.status}`;
  return {
    body: opts.body,
    tag,
    renotify: true,
    data: {
      status: opts.status,
      url: typeof window === 'undefined' ? '/' : window.location.href,
    },
  };
}

// `showViaConstructor`'s only caller (`showCompletionNotification`) already
// checks `typeof Notification === 'undefined'` and
// `Notification.permission !== 'granted'` before ever calling this
// function, so re-checking either here is unreachable dead code — removed
// rather than tested around (this file's `ToneSpec.gain` default is the
// same pattern above).
function showViaConstructor(opts: CompletionNotificationOpts): CompletionNotificationResult {
  try {
    const note = new Notification(opts.title, notificationOptionsFor(opts));
    activeNotifications.add(note);
    const release = () => {
      note.onclick = null;
      note.onclose = null;
      note.onerror = null;
      activeNotifications.delete(note);
    };
    note.onclick = () => {
      try {
        if (typeof window !== 'undefined') window.focus();
      } catch {
        /* ignore */
      }
      try {
        note.close();
      } catch {
        /* ignore */
      }
    };
    note.onclose = release;
    note.onerror = release;
    return 'shown';
  } catch {
    return 'failed';
  }
}

/** Shows a direct completion notification after the permission check. */
export async function showCompletionNotification(
  opts: CompletionNotificationOpts,
): Promise<CompletionNotificationResult> {
  if (typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission !== 'granted') return 'permission-denied';
  // Preserve the asynchronous turn before constructing a direct notification.
  await Promise.resolve();
  return showViaConstructor(opts);
}
