import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { JiniChatProvider, useJiniChatSlots, useOnFeedback } from '../JiniChatProvider.js';
import { useI18n, useT, useProjectContext, useAnalytics, useChatTransport, useArtifactRegistry } from '../../hooks/context.js';
import { createFakeChatTransport } from '../../hooks/testing/fake-transport.js';
import { RendererRegistry } from '../../artifact-types.js';

function Probe() {
  const t = useT();
  const project = useProjectContext();
  const analytics = useAnalytics();
  const transport = useChatTransport();
  const registry = useArtifactRegistry();
  const slots = useJiniChatSlots();
  const onFeedback = useOnFeedback();
  return (
    <div>
      <span data-testid="t">{t('Hello')}</span>
      <span data-testid="project">{project?.projectId ?? 'none'}</span>
      <span data-testid="has-transport">{transport ? 'yes' : 'no'}</span>
      <span data-testid="has-registry">{registry ? 'yes' : 'no'}</span>
      <span data-testid="has-model-picker-slot">{slots.modelPicker ? 'yes' : 'no'}</span>
      <span data-testid="has-feedback">{onFeedback ? 'yes' : 'no'}</span>
      <button type="button" onClick={() => analytics.track('probe_clicked')}>
        track
      </button>
    </div>
  );
}

describe('JiniChatProvider', () => {
  it('wires transport/project/i18n/analytics/artifactRegistry/slots/onFeedback into context', () => {
    const transport = createFakeChatTransport();
    const registry = new RendererRegistry();
    render(
      <JiniChatProvider
        transport={transport}
        project={{ projectId: 'proj-1', files: [], resolveFileUrl: (p) => p, resolveRawUrl: (p) => p }}
        i18n={{ locale: 'en', t: (key) => `[${key}]` }}
        analytics={{ track: () => {} }}
        artifactRegistry={registry}
        slots={{ modelPicker: { value: { agentId: 'claude' }, onChange: () => {} } }}
        onFeedback={() => {}}
      >
        <Probe />
      </JiniChatProvider>,
    );
    expect(screen.getByTestId('t')).toHaveTextContent('[Hello]');
    expect(screen.getByTestId('project')).toHaveTextContent('proj-1');
    expect(screen.getByTestId('has-transport')).toHaveTextContent('yes');
    expect(screen.getByTestId('has-registry')).toHaveTextContent('yes');
    expect(screen.getByTestId('has-model-picker-slot')).toHaveTextContent('yes');
    expect(screen.getByTestId('has-feedback')).toHaveTextContent('yes');
  });

  it('falls back to passthrough i18n and undefined project/slots when omitted', () => {
    const transport = createFakeChatTransport();
    render(
      <JiniChatProvider transport={transport}>
        <Probe />
      </JiniChatProvider>,
    );
    expect(screen.getByTestId('t')).toHaveTextContent('Hello');
    expect(screen.getByTestId('project')).toHaveTextContent('none');
    expect(screen.getByTestId('has-model-picker-slot')).toHaveTextContent('no');
  });

  it('useChatTransport() throws outside a provider', () => {
    function Bare() {
      useChatTransport();
      return null;
    }
    expect(() => render(<Bare />)).toThrow(/JiniChatProvider/);
  });
});

function LocaleProbe() {
  const { locale, t } = useI18n();
  return <div>
    <span data-testid="locale">{locale}</span>
    <span data-testid="folders">{t('Folders ({count})', { count: 3 })}</span>
    <span data-testid="missing">{t('Host {name} {remaining}', { name: 'Ada' })}</span>
  </div>;
}

it('updates locale, resolves regional tags and interpolates unknown keys', async () => {
  const transport = createFakeChatTransport();
  const view = (locale: string) => <JiniChatProvider transport={transport} locale={locale}><LocaleProbe /></JiniChatProvider>;
  const { rerender } = render(view('es-MX'));
  expect(screen.getByTestId('locale')).toHaveTextContent('es');
  expect(screen.getByTestId('folders')).toHaveTextContent('Folders (3)');
  await waitFor(() => expect(screen.getByTestId('folders')).toHaveTextContent('Carpetas (3)'));
  expect(screen.getByTestId('missing')).toHaveTextContent('Host Ada {remaining}');
  rerender(view('zh-Hant-HK'));
  expect(screen.getByTestId('locale')).toHaveTextContent('zh-TW');
  await waitFor(() => expect(screen.getByTestId('folders')).toHaveTextContent('資料夾（3）'));
  rerender(view('zh-CN'));
  await waitFor(() => expect(screen.getByTestId('folders')).toHaveTextContent('文件夹（3）'));
  rerender(view('invalid-locale'));
  expect(screen.getByTestId('locale')).toHaveTextContent('en');
  expect(screen.getByTestId('folders')).toHaveTextContent('Folders (3)');
});

it('inherits the nearest adapter unless the nested provider supplies a locale or adapter', async () => {
  const transport = createFakeChatTransport();
  const adapter = { locale: 'host', t: (key: string) => `Custom: ${key}` };
  const outer = (children: import('react').ReactNode) => <JiniChatProvider transport={transport} locale="es">{children}</JiniChatProvider>;
  const { rerender } = render(outer(<JiniChatProvider transport={transport}><LocaleProbe /></JiniChatProvider>));
  await waitFor(() => expect(screen.getByTestId('folders')).toHaveTextContent('Carpetas (3)'));
  rerender(outer(<JiniChatProvider transport={transport} locale="zh-TW"><LocaleProbe /></JiniChatProvider>));
  await waitFor(() => expect(screen.getByTestId('folders')).toHaveTextContent('資料夾（3）'));
  rerender(outer(<JiniChatProvider transport={transport} locale="en" i18n={adapter}><LocaleProbe /></JiniChatProvider>));
  expect(screen.getByTestId('locale')).toHaveTextContent('host');
  expect(screen.getByTestId('folders')).toHaveTextContent('Custom: Folders ({count})');
});

it('uses the explicit adapter even when the supplied locale is unsupported', () => {
  const i18n = { locale: 'custom', t: (key: string) => key };
  render(<JiniChatProvider transport={createFakeChatTransport()} locale="invalid-locale" i18n={i18n}>
    <LocaleProbe />
  </JiniChatProvider>);
  expect(screen.getByTestId('locale')).toHaveTextContent('custom');
});
