import { useState } from 'react';
import { readCachedContinueLevel, writeCachedContinueLevel } from '../hooks/composer-draft-cache.js';

export function useContinueNoticeDismissal({ conversationId }: { conversationId: string | null | undefined }) {
  const [local, setLocal] = useState<{ conversationId: string | null | undefined; level: number } | null>(null);
  // Keep the mounted pane responsive if session storage is blocked, without leaking to another chat.
  const localLevel = local && local.conversationId === conversationId ? local.level : 0;
  const dismissedLevel = Math.max(localLevel, readCachedContinueLevel({ conversationId }));
  function dismiss(level: number) {
    writeCachedContinueLevel({ conversationId, level });
    setLocal({ conversationId, level: Math.max(dismissedLevel, level) });
  }
  return { dismissedLevel, dismiss };
}
