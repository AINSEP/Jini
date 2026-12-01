// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ConsentOverviewTab } from '../ConsentOverviewTab.js';
import type { ConsentReadiness } from '../settings.hooks.js';

afterEach(cleanup);

it('renders a blocker without a code and links its field to the banner settings', () => {
  const readiness: ConsentReadiness = {
    ready: false, enabled: false, blockingProblems: [{ field: 'title', message: 'Supply a banner title.' }],
    declarations: [], warnings: [], truncated: false, limitations: [],
  };
  render(<ConsentOverviewTab liveEnabled={false} hasUnpublished={false}
    readiness={readiness} readinessError={null} t={key => key} />);
  const blockers = within(screen.getByRole('region', { name: 'Before you turn it on' }));
  expect(blockers.getByText('Supply a banner title.').textContent).toBe('Supply a banner title.');
  expect(blockers.getByRole('link', { name: 'Fix' }).getAttribute('href')).toBe('/admin/consent?tab=banner');
  expect(blockers.queryByText('Nothing blocks the banner.')).toBeNull();
});
