import type { ComponentType } from 'react';

export interface ScreenHost {
  colorScheme: 'light' | 'dark';
  theme: Readonly<Record<string, string>>;
  resolveImage?(input: { url: string }): string | null;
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

export interface ScreenEntry extends Pick<ScreenEngine, 'id' | 'version'> {
  load(): Promise<ScreenEngine>;
}

export interface ScreenRegistry {
  current: ScreenEntry | undefined;
  find(key: Pick<ScreenEntry, 'id' | 'version'>): ScreenEntry | undefined;
}

/** First entry draws new replies. Older versions remain addressable for replay. */
export function createScreenRegistry({ entries }: { entries: readonly ScreenEntry[] }): ScreenRegistry {
  const cached = entries.map(entry => {
    let pending: Promise<ScreenEngine> | undefined;
    return {
      id: entry.id,
      version: entry.version,
      load: () => pending ??= Promise.resolve().then(() => entry.load()).then(engine => {
        if (engine.id !== entry.id || engine.version !== entry.version) throw new Error('Screen version mismatch');
        return engine;
      }),
    };
  });
  return {
    current: cached[0],
    find: ({ id, version }) => cached.find(entry => entry.id === id && entry.version === version),
  };
}

/** Resolve at the start of each turn. The host keeps its setting outside saved transcripts. */
export async function screenRunInstructions({ enabled, registry }: {
  enabled: boolean; registry: ScreenRegistry;
}): Promise<string> {
  if (!enabled || !registry.current) return '';
  const engine = await registry.current.load();
  return [
    'Use a screen for anything you want to show or collect, including tables, charts, forms and choices.',
    'Do not also call a card tool to draw the same thing.',
    'Never replace approval cards (delete, pay, send money) or cards that take a key or password.',
    'A screen must never ask for a key, password or payment approval.',
    'Write a fenced block in your reply. Start with the exact line',
    '```screen ' + engine.id + '@' + engine.version,
    'then the source, then a line containing only ```.',
    'Use one display per result. Do not also call card, chart or form tools for the same content.',
    'Keep existing approval and confirmation flows. Screen submissions are ordinary chat messages.',
    engine.instructions,
  ].join('\n');
}
