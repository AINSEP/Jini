// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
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

  it('keeps edits after the newest of two retries loads', async () => {
    const identity = { name: 'Current', iconUrl: '', webAddress: '' };
    let releaseSlow!: (value: typeof identity) => void;
    let releaseFast!: (value: typeof identity) => void;
    const slow = new Promise<typeof identity>((resolve) => { releaseSlow = resolve; });
    const fast = new Promise<typeof identity>((resolve) => { releaseFast = resolve; });
    const load = vi.fn<AppIdentityPort['load']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(slow)
      .mockReturnValueOnce(fast);
    const port: AppIdentityPort = { load, save: async () => {} };
    const { unmount } = render(<AppIdentity useAppIdentityHook={() => useAppIdentity({ port })} />);

    const retry = await screen.findByRole('button', { name: 'Try again' });
    await userEvent.click(retry);
    await userEvent.click(retry);
    expect(load.mock.calls[1]?.[0]?.signal?.aborted).toBe(true);
    await act(async () => releaseFast(identity));
    const name = await screen.findByLabelText('Name');
    await userEvent.type(name, ' edited');
    await act(async () => releaseSlow({ ...identity, name: 'Old' }));

    expect(name).toHaveValue('Current edited');
    unmount();
    expect(load.mock.calls[2]?.[0]?.signal?.aborted).toBe(true);
  });

  it('retries a failed load and keeps text typed while a save runs', async () => {
    const load = vi.fn<AppIdentityPort['load']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ name: 'Old', iconUrl: '', webAddress: '' });
    let finish!: () => void;
    const port: AppIdentityPort = { load, save: () => new Promise<void>((resolve) => { finish = resolve; }) };
    render(<AppIdentity useAppIdentityHook={() => useAppIdentity({ port })} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    const name = await screen.findByLabelText('Name');
    await userEvent.type(name, ' one');
    await userEvent.click(screen.getByRole('button', { name: /Save/ }));
    await userEvent.type(name, ' two');
    await act(async () => finish());

    expect(name).toHaveValue('Old one two');
  });
});
