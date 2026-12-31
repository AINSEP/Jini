import { createScreenRegistry, screenRunInstructions, type ReplyScreens } from '@jini-ai/chat/react';
import { openUI } from '@jini-ai/chat/react/openui';
import { fetchWithTimeout } from '@jini-ai/platform/fetch-with-timeout';
import { FETCH_TIMEOUT_MS } from '@jini-ai/core/net';

const registry = createScreenRegistry({ entries: [openUI] });

async function enabledForTurn(): Promise<boolean> {
  const response = await fetchWithTimeout(
    { url: '/api/playground/screens', timeoutMs: FETCH_TIMEOUT_MS.QUICK }, { init: {} },
  );
  return response.ok && (await response.json() as { enabled: boolean }).enabled === true;
}

export function replyInstructions(setEnabled: (enabled: boolean) => void) {
  return async () => {
    const enabled = await enabledForTurn().catch(() => false);
    setEnabled(enabled);
    return screenRunInstructions({ enabled, registry });
  };
}

export function replyScreens(): ReplyScreens {
  const style = getComputedStyle(document.documentElement);
  return {
    registry,
    host: {
      colorScheme: style.colorScheme === 'dark' ? 'dark' : 'light',
      theme: { background: style.backgroundColor, foreground: style.color },
      resolveImage: () => null,
    },
    openLink: url => { window.open(url, '_blank', 'noopener,noreferrer'); },
  };
}
