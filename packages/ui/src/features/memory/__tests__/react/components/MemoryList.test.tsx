import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { I18nProvider, type useT } from '../../../../i18n/index.js';
import { MemoryList } from '../../../react/components/MemoryList.js';

/** A translator that is visibly not the key, so the assertion proves the injected hook ran. */
const useQuotingT: typeof useT = () => (key) => `«${key}»`;

describe('MemoryList', () => {
  it('renders the empty state when nothing is visible', () => {
    render(<MemoryList />);
    expect(screen.getByText('No saved memories yet')).toBeInTheDocument();
    expect(screen.getByText('I prefer dark mode')).toBeInTheDocument();
  });

  it('hides clear/refresh when there are no extractions', () => {
    render(<MemoryList />);
    expect(screen.queryByTitle('Clear extraction history')).toBeNull();
    expect(screen.queryByTitle('Refresh')).toBeNull();
  });

  it('renders translated copy when mounted under an I18nProvider with a matching dictionary', () => {
    render(
      <I18nProvider dictionaries={{ fr: { 'Saved memory': 'Mémoire enregistrée', All: 'Tout' } }} initialLocale="fr">
        <MemoryList />
      </I18nProvider>,
    );
    expect(screen.getByText('Mémoire enregistrée')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Tout/ })).toBeInTheDocument();
  });

  it('publishes no agent handles when no agentHandle is given', () => {
    const { container } = render(<MemoryList />);
    expect(container.querySelector('[data-agent-element]')).toBeNull();
  });

  it('publishes the empty toolbar handle under the agentHandle base', () => {
    const { container } = render(<MemoryList agentHandle="mem" />);
    const handles = [...container.querySelectorAll('.jini-library-toolbar [data-agent-element]')].map((el) => el.getAttribute('data-agent-element'));
    expect(handles).toEqual(['mem-filter-all']);
    expect(container.querySelector('.filter-pill.active')?.textContent).toBe('All0');
    expect(screen.getByText('0 saved')).toBeInTheDocument();
  });

  it('renders the translator supplied through useTHook', () => {
    render(<MemoryList useTHook={useQuotingT} />);
    expect(screen.getByText('«Saved memory»')).toBeInTheDocument();
  });
});
