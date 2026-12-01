import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { JiniChatProvider } from '../JiniChatProvider.js';
import { useT, useChatTransport } from '../../hooks/context.js';
import { createFakeChatTransport } from '../../hooks/testing/fake-transport.js';

function Probe() {
  const t = useT();
  const transport = useChatTransport();
  return (
    <div>
      <span data-testid="t">{t('Hello')}</span>
      <span data-testid="has-transport">{transport ? 'yes' : 'no'}</span>
    </div>
  );
}

describe('JiniChatProvider', () => {
  it('wires transport and i18n into context', () => {
    const transport = createFakeChatTransport();
    render(
      <JiniChatProvider
        transport={transport}
        i18n={{ locale: 'en', t: (key) => `[${key}]` }}
      >
        <Probe />
      </JiniChatProvider>,
    );
    expect(screen.getByTestId('t')).toHaveTextContent('[Hello]');
    expect(screen.getByTestId('has-transport')).toHaveTextContent('yes');
  });

  it('falls back to passthrough i18n when omitted', () => {
    const transport = createFakeChatTransport();
    render(
      <JiniChatProvider transport={transport}>
        <Probe />
      </JiniChatProvider>,
    );
    expect(screen.getByTestId('t')).toHaveTextContent('Hello');
  });

  it('useChatTransport() throws outside a provider', () => {
    function Bare() {
      useChatTransport();
      return null;
    }
    expect(() => render(<Bare />)).toThrow(/JiniChatProvider/);
  });
});
