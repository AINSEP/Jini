import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import { lightColors } from './palette.fixture.js';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { ConsentSettingsView } from '@jini-ai/core/contracts/site/cookie-consent-react';
import { ConsentBannerFields, ConsentLookFields, ConsentRulesFields, type ConsentFieldsProps } from '../ConsentFields.js';

function ConsentSections(props: ConsentFieldsProps) {
  return <><ConsentRulesFields {...props} /><ConsentBannerFields {...props} /><ConsentLookFields {...props} lightColors={lightColors} /></>;
}

const initial: ConsentSettingsView = { enabled: false, regionMode: 'auto', policyVersion: '1', privacyPolicyUrl: '/privacy', title: 'Cookies', message: 'Choose cookies.', acceptLabel: 'Accept all', rejectLabel: 'Reject non-essential', preferencesLabel: 'Preferences' };

describe('cookie consent settings sections', () => {
  it('offers a labeled OFF switch and keyboard-editable copy, region mode and policy version', async () => {
    const changes: unknown[] = [];
    function Host() {
      const [value, setValue] = useState(initial);
      return <ConsentSections value={value} onChange={({ patch }) => { changes.push(patch); setValue(current => ({ ...current, ...patch })); }} disabled={false} />;
    }
    const user = userEvent.setup();
    render(<Host />);
    const toggle = screen.getByRole('switch', { name: 'Enable cookie consent on this site' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    toggle.focus(); await user.keyboard(' ');
    expect(toggle).toHaveAttribute('aria-checked', 'true'); expect(changes[0]).toEqual({ enabled: true });
    await user.selectOptions(screen.getByLabelText('Region mode'), 'opt-out');
    expect(changes[1]).toEqual({ regionMode: 'opt-out' });
    const version = screen.getByLabelText('Policy version');
    await user.clear(version); await user.type(version, '2');
    expect(version).toHaveValue('2');
    expect(screen.getByLabelText('Privacy policy page URL')).toHaveValue('/privacy');
    expect(screen.getByLabelText('Banner message')).toHaveValue('Choose cookies.');
  });
  it('disables fields during loading', () => {
    render(<ConsentSections value={initial} onChange={() => { throw new Error('Disabled controls must not write.'); }} disabled={true} />);
    expect(screen.getByRole('switch')).toBeDisabled(); expect(screen.getByLabelText('Region mode')).toBeDisabled(); expect(screen.getByLabelText('Banner title')).toBeDisabled();
  });
});


it('keeps invalid policy-version drafts out of autosave and autosaves a valid replacement before blur', async () => {
  const changes: unknown[] = [];
  const user = userEvent.setup();
  render(<ConsentSections value={initial} onChange={({ patch }) => changes.push(patch)} disabled={false} />);
  const input = screen.getByLabelText('Policy version');
  await user.clear(input); await user.tab();
  expect(input).toBeInvalid(); expect(changes).toEqual([]);
  await user.type(input, '2');
  expect(changes).toEqual([{ policyVersion: '2' }]);
  await user.tab();
  expect(input).toBeValid(); expect(changes).toEqual([{ policyVersion: '2' }]);
});
it('accepts host translations for native labels and region options', () => {
  render(<ConsentSections value={initial} onChange={() => undefined} disabled={false} dictionary={{ 'Policy version': 'Version de politique', 'Region mode': 'Région', 'Opt-out everywhere (California)': 'Refus possible (Californie)' }} />);
  expect(screen.getByLabelText('Version de politique')).toHaveValue('1'); expect(screen.getByLabelText('Région')).toHaveValue('auto'); expect(screen.getByRole('option', { name: 'Refus possible (Californie)' })).toHaveValue('opt-out');
});

it('keeps a valid policy edit when navigation unmounts the focused input', async () => {
  let saved = initial;
  const user = userEvent.setup();
  const view = render(<ConsentSections value={saved} onChange={({ patch }) => { saved = { ...saved, ...patch }; }} disabled={false} />);
  await user.clear(screen.getByLabelText('Policy version'));
  await user.type(screen.getByLabelText('Policy version'), '2');
  view.unmount();
  expect(saved.policyVersion).toBe('2');
});
