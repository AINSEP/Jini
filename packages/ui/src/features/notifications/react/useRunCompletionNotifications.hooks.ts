import { useEffect, useRef } from 'react';
import { notificationPermission, playSound, showCompletionNotification } from '../../../utils/notifications.js';
import { useT } from '../../i18n/index.js';
import type { NotificationsPreferences } from '../types.js';

interface RunObservation {
  preferences: NotificationsPreferences;
  runId: string | null | undefined;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled' | null | undefined;
}

/** Observe stable run IDs for the lifetime of the host. A terminal first sighting is history,
 * including when the transcript arrives asynchronously or a different conversation opens.
 * Permission requests belong to the settings click, never to this background effect. */
export function useRunCompletionNotifications({ preferences, runId, status }: RunObservation,
  { useTHook = useT }: { useTHook?: typeof useT } = {},
): void {
  const t = useTHook();
  const runs = useRef(new Map<string, 'active' | 'ended'>());
  useEffect(() => {
    if (!runId || !status) return;
    const previous = runs.current.get(runId);
    if (previous === 'ended') return;
    if (status === 'queued' || status === 'running') {
      runs.current.set(runId, 'active');
      return;
    }
    // Claim first, even with alerts disabled. Preference changes cannot replay an ending.
    runs.current.set(runId, 'ended');
    if (previous !== 'active' || status === 'canceled') return;
    alertCompletion({ preferences, status, t });
  }, [preferences, runId, status, t]);
}

function alertCompletion({ preferences, status, t }: {
  preferences: NotificationsPreferences; status: 'succeeded' | 'failed'; t: ReturnType<typeof useT>;
}) {
  const success = status === 'succeeded';
  if (preferences.soundEnabled) playSound({ id: success ? preferences.successSoundId : preferences.failureSoundId });
  if (!preferences.desktopEnabled || notificationPermission() !== 'granted') return;
  void showCompletionNotification({
    status, title: success ? t('Task completed') : t('Task failed'),
    body: success ? t('Your task has finished.') : t('Open the conversation to see what went wrong.'),
  });
}
