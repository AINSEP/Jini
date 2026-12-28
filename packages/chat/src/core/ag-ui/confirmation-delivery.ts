/**
 * Framework-neutral approval projection for hosts that park a call and offer an AG-UI interrupt.
 * The host owns parking and redemption; this value describes a choice, never permission.
 */
export function confirmationChoiceInterrupt(
  { id, message }: { id: string; message: string },
  { exchangeId, display }: { exchangeId?: string; display?: { title: string; summary: string } } = {},
) {
  return {
    id, reason: 'confirmation', message,
    responseSchema: { type: 'string', enum: ['allow', 'deny'] },
    ...(exchangeId || display ? { metadata: {
      ...(exchangeId ? { exchangeId } : {}), ...(display ? { confirmation: display } : {}),
    } } : {}),
  };
}

/** Buffer only the compatibility card until the park hook decides whether a standard interrupt
 * replaces it. Supporting either hook order avoids coupling the host to a drain implementation.
 * @complexity O(1) per event beyond the host's own callbacks. */
export function createConfirmationDelivery<Event extends object, Frame extends { event: Event }, Pause extends object>(
  { write, isConfirmation, pauseOn }: {
    write: (required: { event: Event }) => void;
    isConfirmation: (required: { event: Event }) => boolean;
    pauseOn: (required: Frame) => Pause | undefined;
  }, _optional: Record<string, never> = {},
) {
  const decisions = new WeakMap<Event, boolean>();
  const pending = new WeakSet<Event>();
  return {
    write({ event }: { event: Event }, _optional: Record<string, never> = {}): void {
      if (!isConfirmation({ event })) { write({ event }); return; }
      const parked = decisions.get(event);
      if (parked === undefined) pending.add(event);
      else if (!parked) write({ event });
    },
    pauseOn(frame: Frame, _optional: Record<string, never> = {}): Pause | undefined {
      const interrupt = pauseOn(frame);
      decisions.set(frame.event, Boolean(interrupt));
      // A full registry must retain the compatibility card; dropping it would hide the only answer UI.
      if (pending.delete(frame.event) && !interrupt) write({ event: frame.event });
      return interrupt;
    },
  };
}
