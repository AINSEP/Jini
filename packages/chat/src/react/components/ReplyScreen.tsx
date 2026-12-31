import { type ReactNode, createContext, useContext, useEffect, useState } from 'react';
import type { ScreenBlock } from '../../core/screen-fences.js';
import { dispatchScreenAction, type ScreenEngine, type ScreenHost, type ScreenProps, type ScreenRegistry } from '../screens.js';
import { ExtEventErrorBoundary } from './ExtEventErrorBoundary.js';

export interface ReplyScreens {
  registry: ScreenRegistry;
  host: ScreenHost;
  openLink(url: string): void;
  onError?: ScreenProps['onError'];
}

export const ScreenSettings = createContext<ReplyScreens | undefined>(undefined);
export const ReplyContext = createContext<(ReplyScreens & { send(message: string): Promise<void> }) | undefined>(undefined);

/** Bind message rows to a send handler and explicit or inherited screen settings. */
export function ReplyProvider({ screens, send, children }: {
  screens: ReplyScreens | undefined;
  send(message: string): Promise<void>;
  children: ReactNode;
}) {
  const inherited = useContext(ScreenSettings);
  const settings = screens ?? inherited;
  return <ReplyContext.Provider value={settings && { ...settings, send }}>{children}</ReplyContext.Provider>;
}

export function ReplyScreen({ block, streaming }: { block: ScreenBlock; streaming: boolean }) {
  const context = useContext(ReplyContext);
  const entry = context?.registry.find(block);
  const [engine, setEngine] = useState<ScreenEngine | null>();
  const [failure, setFailure] = useState('');
  const cutOff = !block.closed && !streaming;
  const report = context?.onError;
  useEffect(() => {
    if (cutOff) report?.({ error: { code: 'cut_off' } });
  }, [cutOff, report]);
  useEffect(() => {
    let active = true;
    setEngine(undefined);
    entry?.load().then(value => { if (active) setEngine(value); }, () => { if (active) setEngine(null); });
    return () => { active = false; };
  }, [entry]);
  if (!entry || !context || engine === null) return <>Screen engine {block.id}@{block.version} is not installed.</>;
  if (cutOff) return <>This screen was cut off.</>;
  if (!engine) return null;
  return <ExtEventErrorBoundary name="Screen" onError={() => report?.({ error: { code: 'crashed' } })}>
    <engine.Screen source={block.source} streaming={!block.closed} host={context.host}
      onError={input => {
        setFailure(input.error ? 'This screen could not be displayed.' : '');
        report?.(input);
      }}
      onAction={action => dispatchScreenAction({ action, openLink: context.openLink,
        send: message => { void context.send(message).catch((error: unknown) => {
          setFailure('Message could not be sent.');
          report?.({ error: { code: 'crashed', detail: error instanceof Error ? error.name : 'Send failed' } });
        }); } })} />
    {failure}
  </ExtEventErrorBoundary>;
}

/** Replay a saved screen with the same registry and action handling as a chat row. */
export function SavedScreen({ id, version, source, screens, removeAction }: {
  id: string;
  version: string;
  source: string;
  screens: ReplyScreens & { send(message: string): Promise<void> };
  removeAction?: React.ReactNode;
}) {
  const block = { kind: 'screen', id, version, source, slot: 0, offset: 0, closed: true } as const;
  return <ReplyContext.Provider value={screens}>
    <ReplyScreen key={id + '@' + version} block={block} streaming={false} />
    {removeAction}
  </ReplyContext.Provider>;
}
