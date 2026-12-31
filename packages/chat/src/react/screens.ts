import { createProviderRegistry } from '@jini-ai/core/provider-registry';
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

function answerText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(answerText).filter(Boolean).join(', ');
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value !== 'object') return String(value);
  const entries = Object.entries(value);
  // A checkbox group arrives as one yes/no per choice; name only the ticked ones.
  if (entries.every(([, on]) => typeof on === 'boolean')) return entries.filter(([, on]) => on).map(([name]) => fieldLabel(name)).join(', ');
  return JSON.stringify(value);
}

function fieldLabel(name: string): string {
  const words = name.replace(/^\$/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}

/** The person sees this message in the chat, so answers read as "Name: Ana" lines, not JSON. */
function answerLines(values: Record<string, unknown>): string[] {
  return Object.entries(values).map(([name, value]) => [fieldLabel(name), answerText(value)] as const)
    .filter(([, text]) => text !== '').map(([label, text]) => `${label}: ${text}`);
}

/** Form data goes through the same user turn as typed input. */
export function dispatchScreenAction({ action, send, openLink }: {
  action: ScreenAction;
  send(message: string): void;
  openLink(url: string): void;
}): void {
  if (action.type === 'send_to_assistant') {
    send([action.message, ...answerLines(action.values ?? {})].join('\n'));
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
  // Registry keys identify slots because screen IDs can contain punctuation and repeat across versions.
  const registry = createProviderRegistry<ScreenEntry>({ contract: 'reply screen' }, { defaultProviderId: 'screen_0' });
  entries.forEach((entry, index) => {
    let pending: Promise<ScreenEngine> | undefined;
    const provider: ScreenEntry = {
      id: entry.id,
      version: entry.version,
      load: () => pending ??= Promise.resolve().then(() => entry.load()).then(engine => {
        if (engine.id !== entry.id || engine.version !== entry.version) throw new Error('Screen version mismatch');
        return engine;
      }),
    };
    registry.register({ definition: { id: 'screen_' + index, provider } });
  });
  const versions = registry.list();
  return {
    current: registry.getDefault()?.provider,
    find: ({ id, version }) => versions.find(({ provider }) => provider.id === id && provider.version === version)?.provider,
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
