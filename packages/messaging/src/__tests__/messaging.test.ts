import { describe, expect, it, vi } from 'vitest';
import { createMessagingPort, createTelegramTransport, notifyOwnerTool } from '../index.js';
import type { SendResult, Transport } from '../index.js';

describe('createMessagingPort', () => {
  it('forwards text, the recipient and options and returns the delivery receipt', async () => {
    const receipt = { ok: true, value: { messageId: 'message-1' } } satisfies SendResult;
    const send = vi.fn<Transport['send']>().mockResolvedValue(receipt);
    const port = createMessagingPort({ send });

    await expect(port.send('Report ready', 'owner-1', { silent: true })).resolves.toEqual(receipt);
    expect(send.mock.calls).toStrictEqual([
      [{ text: 'Report ready', recipient: 'owner-1', options: { silent: true } }],
    ]);
  });

  it('preserves an adapter error and omits options when they were absent', async () => {
    const failure = {
      ok: false,
      error: { code: 'not_configured', message: 'Configure the transport.' },
    } satisfies SendResult;
    const send = vi.fn<Transport['send']>().mockResolvedValue(failure);
    const port = createMessagingPort({ send });

    await expect(port.send('Report ready', 'owner-1')).resolves.toEqual(failure);
    expect(send.mock.calls).toStrictEqual([[{ text: 'Report ready', recipient: 'owner-1' }]]);
  });

  it('maps provider exceptions to a typed error without exposing their contents', async () => {
    const send = vi.fn<Transport['send']>().mockRejectedValue(new Error('private provider details'));
    const port = createMessagingPort({ send });

    await expect(port.send('Report ready', 'owner-1')).resolves.toEqual({
      ok: false,
      error: { code: 'transport_error', message: 'The messaging transport failed.' },
    });
  });
});

describe('messaging placeholders', () => {
  it('returns an explicit Telegram stub failure through the port', async () => {
    const port = createMessagingPort(createTelegramTransport());

    await expect(port.send('Report ready', 'owner-1')).resolves.toEqual({
      ok: false,
      error: { code: 'not_implemented', message: 'Telegram delivery is not implemented.' },
    });
  });

  it('keeps the tool disabled and limits agent-provided input to text', () => {
    expect(notifyOwnerTool.name).toBe('messaging.notify_owner');
    expect(notifyOwnerTool.enabledByDefault).toBe(false);
    expect(notifyOwnerTool.inputSchema).toStrictEqual({
      type: 'object',
      properties: { text: { type: 'string', minLength: 1 } },
      required: ['text'],
      additionalProperties: false,
    });
  });
});
