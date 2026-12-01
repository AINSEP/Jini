// @vitest-environment jsdom
import { render, screen } from '../../../__tests__/ui-kit-render-support.js';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider, type useT } from '../../../features/i18n/index.js';
import type { TranslationDict } from '../../../features/i18n/types.js';
import { PillButton } from '../../components/PillButton.js';
import { AGENT_LABEL_ATTRIBUTE } from '@jini-ai/core/agent-handles';
import { SecretInput } from '../../components/SecretInput.js';

/** A translator that is visibly not the key, so the assertion proves the injected hook ran. */
const useQuotingT: typeof useT = () => (key) => `«${key}»`;

const FR: TranslationDict = { Show: 'Afficher' };

function inFrench(ui: React.ReactNode) {
  return <I18nProvider dictionaries={{ fr: FR }} initialLocale="fr">{ui}</I18nProvider>;
}

describe('PillButton agent-handle hook', () => {
  it('addresses the button with the handle from the injected hook', () => {
    const useAgentHandleHook = vi.fn(() => 'fake-handle');
    render(<PillButton label="Schedule" onClick={vi.fn()} agentHandle="mine" useAgentHandleHook={useAgentHandleHook} />);
    expect(useAgentHandleHook).toHaveBeenCalledWith(expect.objectContaining({ agentHandle: 'mine' }));
    expect(screen.getByRole('button', { name: 'Schedule' }).outerHTML).toContain('fake-handle');
  });
});

describe('PillButton agent label', () => {
  it('labels a handle-addressed button by its text, and as "Action" when the label is markup with no aria-label', () => {
    const useAgentHandleHook = () => 'pill';
    render(<>
      <PillButton label="Schedule" onClick={vi.fn()} useAgentHandleHook={useAgentHandleHook} />
      <PillButton label={<span>Rich</span>} onClick={vi.fn()} useAgentHandleHook={useAgentHandleHook} />
    </>);
    expect(screen.getByRole('button', { name: 'Schedule' }).getAttribute(AGENT_LABEL_ATTRIBUTE)).toBe('Schedule');
    expect(screen.getByRole('button', { name: 'Rich' }).getAttribute(AGENT_LABEL_ATTRIBUTE)).toBe('Action');
  });
});

describe('SecretInput translation hook', () => {
  it('renders the translator supplied through useTHook', () => {
    render(<SecretInput label="API key" useTHook={useQuotingT} />);
    expect(screen.getByRole('button', { name: '«Show» API key' })).toBeInTheDocument();
  });

  it('renders the translated toggle label from the real provider, not the key', () => {
    render(inFrench(<SecretInput label="API key" />));
    expect(screen.getByRole('button', { name: 'Afficher API key' })).toBeInTheDocument();
  });
});
