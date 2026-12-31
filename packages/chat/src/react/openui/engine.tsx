import { createContext, useContext, useMemo, useState } from 'react';
import { BuiltinActionType, Renderer, type ActionEvent, type ComponentRenderProps, type ParseResult } from '@openuidev/react-lang';
import { openuiLibrary } from '@openuidev/react-ui/genui-lib';
import { ThemeProvider } from '@openuidev/react-components/theme';
import type { ScreenHost, ScreenProps } from '../screens.js';

import { mediaSource } from './media.js';

import { players } from './video.js';

const extended = openuiLibrary.extend!({ components: { add: players } });

interface Policy {
  resolve: ScreenHost['resolveImage'];
  admitted: WeakSet<object>;
}

const ImagePolicy = createContext<Policy>({ resolve: undefined, admitted: new WeakSet() });

/** Some blocks consume nested item props directly, without rendering their child component. */
function admit(value: unknown, policy: Policy): unknown {
  if (typeof value === 'string') return value.replaceAll('![', '!&#91;');
  if (Array.isArray(value)) return value.map(item => admit(item, policy));
  if (!value || typeof value !== 'object') return value;
  if (policy.admitted.has(value)) return value;
  const safe = Object.fromEntries(Object.entries(value).map(([key, field]) => {
    if (key === 'src' || key === 'bgImageSrc') {
      return [key, typeof field === 'string' ? mediaSource(field, policy.resolve) : undefined];
    }
    return [key, admit(field, policy)];
  }));
  policy.admitted.add(safe);
  return safe;
}

type Fields = Record<string, unknown>;

function Pictures({ props, children }: { props: Fields; children(props: Fields): React.ReactNode }) {
  const [broken, setBroken] = useState<Set<string>>(new Set());
  const gallery = Array.isArray(props.images);
  const pictures: Fields[] = gallery ? props.images as Fields[] : [props];
  const visible = pictures.filter(({ src }) => typeof src === 'string' && !broken.has(src));
  return <>
    {visible.length > 0 && <div onErrorCapture={event => {
      if (!(event.target instanceof HTMLImageElement)) return;
      const src = event.target.getAttribute('src');
      if (src) setBroken(previous => new Set(previous).add(src));
    }}>{children(gallery ? { ...props, images: visible } : props)}</div>}
    {pictures.map(({ src }, index) => {
      if (typeof src === 'string' && !broken.has(src)) return null;
      return <span key={index}>{src ? 'Image failed to load.' : 'Image blocked.'}</span>;
    })}
  </>;
}

function guarded(name: string) {
  const definition = extended.components[name]!;
  const View = definition.component;
  function Component(input: ComponentRenderProps) {
    const resolver = useContext(ImagePolicy);
    const props = admit(input.props, resolver) as Record<string, unknown>;
    if (name.startsWith('Image')) {
      return <Pictures props={props}>{safe => <View {...input} props={safe} />}</Pictures>;
    }
    return <View {...input} props={props} />;
  }
  return { ...definition, component: Component };
}

// The general library uses Stack as root and excludes the HTML and video views.
const names = Object.keys(extended.components).filter(name => name === 'Video' || !/html|video|iframe/i.test(name));
const library = { ...extended, components: Object.fromEntries(names.map(name => [name, guarded(name)])) };

const guide = extended.prompt({
  preamble: 'Inside a screen fence use OpenUI Lang.',
  bindings: true,
  toolCalls: false,
});

// Keep every positional signature and the binding and action rules. Drop duplicate prose.
export const instructions = guide.split('\n').map(line => {
  const name = line.slice(0, line.indexOf('('));
  return Object.hasOwn(library.components, name) ? line.split(' — ')[0] : line;
}).join('\n');

/** The library nests answers as { form: { field: { value, componentType } } }; keep field and value. */
function formAnswers(state: Record<string, unknown> = {}): Record<string, unknown> {
  const answers: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(state)) {
    if (!isRecord(entry)) answers[name] = entry;
    else if ('value' in entry && 'componentType' in entry) answers[name] = entry.value;
    else Object.assign(answers, formAnswers(entry));
  }
  return answers;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function action(event: ActionEvent, send: ScreenProps['onAction']) {
  if (event.type === BuiltinActionType.OpenUrl && typeof event.params.url === 'string') {
    const url = URL.parse(event.params.url);
    if (url && ['http:', 'https:'].includes(url.protocol)) send({ type: 'open_link', url: url.href });
  }
  if (event.type === BuiltinActionType.ContinueConversation) {
    const values = { ...formAnswers(event.formState), ...event.params };
    send({ type: 'send_to_assistant', message: event.humanFriendlyMessage,
      ...(Object.keys(values).length ? { values } : {}) });
  }
}

function outcome(result: ParseResult | null) {
  if (result?.meta.incomplete) return { code: 'cut_off' as const };
  if (!result?.root || result.meta.errors.length || result.meta.unresolved.length) return { code: 'invalid' as const };
  return null;
}

export function Screen({ source, streaming, host, onAction, onError }: ScreenProps) {
  const policy = useMemo(() => ({ resolve: host.resolveImage, admitted: new WeakSet<object>() }), [host.resolveImage]);
  return <ThemeProvider mode={host.colorScheme} lightTheme={host.theme} darkTheme={host.theme}>
    <ImagePolicy.Provider value={policy}>
      <Renderer response={source} isStreaming={streaming} library={library}
        toolProvider={null} publishObservability={false}
        onError={errors => {
          if (errors.some(error => error.code === 'render-error')) onError({ error: { code: 'crashed' } });
        }}
        onParseResult={result => onError({ error: streaming ? null : outcome(result) })}
        onAction={event => action(event, onAction)} />
    </ImagePolicy.Provider>
  </ThemeProvider>;
}
