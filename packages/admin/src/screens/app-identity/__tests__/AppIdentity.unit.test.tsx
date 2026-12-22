// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { AppIdentity } from '../AppIdentity.js';
import { useAppIdentity, type AppIdentityPort } from '../hooks/use-app-identity.hooks.js';

describe('AppIdentity', () => {
  it('loads, saves the trimmed draft and keeps a save failure with its code', async () => {
    const save = vi.fn<AppIdentityPort['save']>()
      .mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'STORE_FULL' }))
      .mockResolvedValue(undefined);
    const port: AppIdentityPort = { load: async () => ({ name: 'Old', iconUrl: '', webAddress: '' }), save };
    render(<AppIdentity useAppIdentityHook={() => useAppIdentity({ port })} />);

    const name = await screen.findByLabelText('Name');
    await userEvent.clear(name);
    await userEvent.type(name, ' New ');
    await userEvent.click(screen.getByRole('button', { name: /Save/ }));
    expect(await screen.findByText('disk full (STORE_FULL)')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Save/ }));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(save).toHaveBeenLastCalledWith({ identity: { name: 'New', iconUrl: '', webAddress: '' } });
  });
});
