import type { ComponentType } from 'react';

export interface ScreenHost {
  colorScheme: 'light' | 'dark';
  theme: Readonly<Record<string, string>>;
  resolveImage(input: { url: string }): string | null;
}

export type ScreenAction =
  | { type: 'send_to_assistant'; message: string; values?: Record<string, unknown> }
  | { type: 'open_link'; url: string };

export interface ScreenProps {
  source: string;
  streaming: boolean;
  host: ScreenHost;
  onAction(action: ScreenAction): void;
  onError(input: { error: { code: 'invalid' | 'cut_off' | 'crashed'; detail?: string } | null }): void;
}

export interface ScreenEngine {
  id: string;
  version: string;
  instructions: string;
  Screen: ComponentType<ScreenProps>;
}

/** Form data goes through the same user turn as typed input. */
export function dispatchScreenAction({ action, send, openLink }: {
  action: ScreenAction;
  send(message: string): void;
  openLink(url: string): void;
}): void {
  if (action.type === 'send_to_assistant') {
    send(action.values ? action.message + '\n' + JSON.stringify(action.values) : action.message);
    return;
  }
  const url = URL.parse(action.url);
  if (url && ['https:', 'http:'].includes(url.protocol)) openLink(url.href);
}
