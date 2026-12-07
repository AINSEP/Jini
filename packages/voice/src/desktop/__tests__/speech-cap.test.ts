/**
 * Edge inputs at several host boundaries: an unparseable capture URL, an
 * empty POSIX launcher path, the default quit deadline timer, and an invalid speech sample cap.
 * The first three remain in Desktop Host; the sample cap belongs to Voice.
 */
import { expect, it } from 'vitest';
import { registerSpeechIpc } from '../speech-ipc.js';

it.each([-1, 1.5, Number.POSITIVE_INFINITY])('refuses a speech sample cap of %s before registering any handler', maxSamples => {
  const registered: string[] = [];
  const register = () => registerSpeechIpc({
    ipcMain: { handle: ({ channel }) => { registered.push(channel); } },
    port: { isAvailable: async () => ({ available: true }), transcribe: async () => ({ text: '', elapsedMs: 0 }) },
    channelNamespace: 'app:speech', isTrustedSender: () => true,
    messages: { senderRefused: 'refused', invalidRate: 'rate', invalidSamples: 'samples', missingSenderGuard: 'guard', tooManySamples: ({ maxSamples: cap }) => `at most ${cap} samples` },
  }, { maxSamples });
  expect(register).toThrow(RangeError);
  expect(register).toThrow(`at most ${maxSamples} samples`);
  expect(registered).toEqual([]);
});
