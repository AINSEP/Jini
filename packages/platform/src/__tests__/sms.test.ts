import { describe, expect, it, vi } from 'vitest';
import { createSmsDelivery, type SmsDeliveryDependencies } from '../sms.js';

const message = { workspaceId: 'workspace', to: ' +12025550123 ', text: 'Reminder', idempotencyKey: 'reminder' };
const signal = new AbortController().signal;

function setup(suppressed = false) {
  const send = vi.fn<SmsDeliveryDependencies['send']>().mockResolvedValue({ status: 'accepted', providerMessageId: 'receipt' });
  const isSuppressed = vi.fn().mockResolvedValue(suppressed);
  return { deliver: createSmsDelivery({ isSuppressed, send }), isSuppressed, send };
}

describe('SMS delivery', () => {
  it('checks suppression against the same number used for transport', async () => {
    const { deliver, isSuppressed, send } = setup();
    await expect(deliver(message, signal)).resolves.toEqual({ status: 'accepted', providerMessageId: 'receipt' });
    expect(isSuppressed).toHaveBeenCalledWith({ workspaceId: 'workspace', to: '+12025550123' });
    expect(send).toHaveBeenCalledWith({ ...message, to: '+12025550123' }, signal);
  });

  it('keeps a suppressed message out of the provider', async () => {
    const { deliver, send } = setup(true);
    await expect(deliver(message, signal)).resolves.toEqual({ status: 'suppressed' });
    expect(send).not.toHaveBeenCalled();
  });

  it('leaves transport untouched when suppression lookup fails or is cancelled', async () => {
    const { deliver, isSuppressed, send } = setup();
    const reason = new Error('lookup unavailable');
    isSuppressed.mockRejectedValueOnce(reason);
    await expect(deliver(message, signal)).rejects.toBe(reason);

    const controller = new AbortController();
    isSuppressed.mockImplementationOnce(async () => {
      controller.abort(reason);
      return false;
    });
    await expect(deliver(message, controller.signal)).rejects.toBe(reason);
    expect(send).not.toHaveBeenCalled();
  });

  it('classifies a transport exception as ambiguous acceptance', async () => {
    const { deliver, send } = setup();
    send.mockRejectedValueOnce(new Error('disconnected'));
    await expect(deliver(message, signal)).resolves.toEqual({ status: 'unknown' });
  });
});
