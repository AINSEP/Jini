import { describe, expect, it, vi } from 'vitest';

import { confirmationChoiceInterrupt, createConfirmationDelivery } from '../server.js';

describe('confirmationChoiceInterrupt', () => {
  it('describes an allow or deny choice and adds only the metadata given', () => {
    expect(confirmationChoiceInterrupt({ id: 'a', message: 'Send?' })).toEqual({
      id: 'a', reason: 'confirmation', message: 'Send?', responseSchema: { type: 'string', enum: ['allow', 'deny'] },
    });
    const display = { title: 'Send', summary: 'One mail' };
    expect(confirmationChoiceInterrupt({ id: 'a', message: 'Send?' }, { exchangeId: 'e', display }).metadata)
      .toEqual({ exchangeId: 'e', confirmation: display });
  });
});

describe('createConfirmationDelivery', () => {
  const card = { card: true };
  function delivery(parks: boolean) {
    const write = vi.fn();
    const port = createConfirmationDelivery({
      write, isConfirmation: ({ event }: { event: { card?: boolean } }) => event.card === true,
      pauseOn: () => (parks ? { id: 'pause' } : undefined),
    });
    return { write, port };
  }

  it.each([['card first', true], ['park first', false]] as const)('drops a parked card, %s', (_name, cardFirst) => {
    const { write, port } = delivery(true);
    if (cardFirst) port.write({ event: card });
    expect(port.pauseOn({ event: card })).toEqual({ id: 'pause' });
    if (!cardFirst) port.write({ event: card });
    expect(write).not.toHaveBeenCalled();
  });

  it.each([true, false])('keeps a card that was not parked (card first %s)', (cardFirst) => {
    const { write, port } = delivery(false);
    const event = { card: true };
    if (cardFirst) port.write({ event });
    port.pauseOn({ event });
    if (!cardFirst) port.write({ event });
    expect(write.mock.calls).toEqual([[{ event }]]);
  });

  it('passes other events straight through', () => {
    const { write, port } = delivery(true);
    const event = { card: false };
    port.write({ event });
    expect(write).toHaveBeenCalledWith({ event });
  });
});
