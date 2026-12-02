import { useState } from 'react';
import type { useT } from '../../../i18n/index.js';
import { notificationPermission, playSound, requestNotificationPermission, showCompletionNotification } from '../../../../utils/notifications.js';
import type { TestStatus } from '../../rules.js';
import type { NotificationsPreferences } from '../../types.js';

import type { NotificationsTabLabels } from './NotificationsTab.js';

/** Host-supplied copy is already translated; only missing labels go through t. */
function notificationLabels({ t, labels }: { t: ReturnType<typeof useT>; labels: NotificationsTabLabels | undefined }) {
  const defaults: Required<NotificationsTabLabels> = {
    completionSoundTitle: 'Completion sound',
    completionSoundHint: 'Play a sound when a task finishes.',
    successSoundLabel: 'Success sound',
    failureSoundLabel: 'Failure sound',
    desktopTitle: 'Desktop notifications',
    desktopHint: 'Show a system notification when a task finishes.',
    desktopUnsupported: 'Desktop notifications are not supported in this browser.',
    desktopBlocked: 'Desktop notifications are blocked. Enable them in your browser settings.',
    sendTestLabel: 'Send test notification',
    testSentLabel: 'Test notification sent.',
    testFailedLabel: 'Could not send a test notification.',
    activeLabel: 'On',
    offLabel: 'Off',
  };
  return Object.fromEntries(Object.entries(defaults).map(([key, value]) =>
    [key, labels?.[key as keyof NotificationsTabLabels] ?? t(value)],
  )) as Required<NotificationsTabLabels>;
}

/** Resolve copy and manage sound, browser permission, and test-notification actions. */
export function useNotificationsTab({ preferences, onChange, testNotificationTitle, testNotificationBody, labels, t }: {
  preferences: NotificationsPreferences;
  onChange: (patch: Partial<NotificationsPreferences>) => void;
  testNotificationTitle: string | undefined;
  testNotificationBody: string | undefined;
  labels: NotificationsTabLabels | undefined;
  t: ReturnType<typeof useT>;
}, _options = {}) {
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(() => notificationPermission());
  const [testStatus, setTestStatus] = useState<TestStatus | null>(null);

  const toggleSound = () => {
    const next = !preferences.soundEnabled;
    onChange({ soundEnabled: next });
    if (next) playSound({ id: preferences.successSoundId });
  };

  const toggleDesktop = async () => {
    if (preferences.desktopEnabled) {
      onChange({ desktopEnabled: false });
      return;
    }
    const result = await requestNotificationPermission();
    setPermission(result);
    onChange({ desktopEnabled: result === 'granted' });
  };

  const sendTestNotification = async () => {
    const result = await showCompletionNotification({
      status: 'succeeded',
      title: testNotificationTitle ?? t('Test successful'),
      body: testNotificationBody ?? t('This is what a completion notification looks like.'),
    });
    setPermission(notificationPermission());
    // Only 'shown' vs. everything-else is a distinction this component can
    // ever actually show — see NotificationsTab's doc comment for
    // why 'permission-denied'/'unsupported' collapse into the same "failed"
    // outcome here rather than getting their own dead states.
    setTestStatus(result === 'shown' ? 'sent' : 'failed');
  };

  return { permission, testStatus, ...notificationLabels({ t, labels }), toggleSound, toggleDesktop, sendTestNotification };
}
