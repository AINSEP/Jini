export interface OwnerSurface {
  ownerId: string;
  windowId: string;
  appId?: string;
}

interface WindowExchangePorts<Answer> {
  isActive(surface: OwnerSurface): boolean;
  /** Forward to the exchange store. Throw on rejection, including retryable validation errors. */
  answer(input: { exchangeId: string; ownerId: string; answer: Answer }): void;
}

interface WindowWatch<Card> {
  surface: OwnerSurface;
  signal: AbortSignal;
  send(cards: readonly Card[]): void;
}

interface WindowOffer<Card> {
  exchangeId: string;
  initiator: OwnerSurface;
  direct: boolean;
  signal: AbortSignal;
  render(windowId: string): Card;
}

function canReceive<Card>(offer: WindowOffer<Card>, surface: OwnerSurface): boolean {
  const from = offer.initiator;
  // An app switch invalidates the previous membership, including on the initiating window.
  if (surface.ownerId !== from.ownerId || surface.appId !== from.appId) return false;
  return from.appId !== undefined || surface.windowId === from.windowId;
}

function onAbort(signal: AbortSignal, detach: () => void): () => void {
  signal.addEventListener('abort', detach, { once: true });
  return () => signal.removeEventListener('abort', detach);
}

/** Routes host-authenticated windows to a single canonical exchange. The host supplies an offer
 * signal tied to the initiating operation and withdraws the offer when its exchange store closes.
 */
export function createWindowExchangeDelivery<Card, Answer>(ports: WindowExchangePorts<Answer>) {
  const offers = new Map<string, WindowOffer<Card> & { withdraw(): void }>();
  const watchers = new Set<() => void>();

  function publish(): void {
    for (const notify of [...watchers]) notify();
  }

  function snapshot(surface: OwnerSurface): Card[] {
    return [...offers.values()]
      .filter(offer => canReceive(offer, surface))
      // The initiating modal delivers its own copy of the direct card.
      .filter(offer => !(offer.direct && offer.initiator.windowId === surface.windowId))
      .map(offer => offer.render(surface.windowId));
  }

  function watch({ surface: input, signal, send }: WindowWatch<Card>): () => void {
    const surface = { ...input };
    const detach = () => {
      watchers.delete(notify);
      removeAbort();
    };
    function notify(): void {
      // A previous subscriber may synchronously disconnect this one during publication.
      if (!watchers.has(notify)) return;
      try {
        if (!ports.isActive(surface)) { detach(); return; }
        const completion: unknown = send(snapshot(surface));
        // An async transport can be assigned to the void callback contract.
        if (completion instanceof Promise) void completion.catch(detach);
      // Failed rendering or transport cannot affect the underlying exchange.
      } catch { detach(); }
    }
    if (signal.aborted || !ports.isActive(surface)) return () => {};
    const removeAbort = onAbort(signal, detach);
    watchers.add(notify);
    notify();
    return detach;
  }

  function offer(input: WindowOffer<Card>): () => void {
    const { exchangeId, signal } = input;
    const initiator = { ...input.initiator };
    // Refuse to overwrite an existing binding even if the host passes the same exchange twice.
    if (offers.has(exchangeId)) throw new Error('Window exchange already offered');
    if (signal.aborted || !ports.isActive(initiator)) return () => {};
    const withdraw = () => {
      // An old disposer must never remove a later offer with the same correlation ID.
      if (offers.get(exchangeId)?.withdraw !== withdraw) return;
      offers.delete(exchangeId);
      removeAbort();
      publish();
    };
    const removeAbort = onAbort(signal, withdraw);
    offers.set(exchangeId, { ...input, initiator, withdraw });
    publish();
    return withdraw;
  }

  function respond({ exchangeId, from, answer }: { exchangeId: string; from: OwnerSurface; answer: Answer }): void {
    const pending = offers.get(exchangeId);
    // Verify delivery binding again because memberships can change after rendering a card.
    if (!pending || !ports.isActive(from) || !canReceive(pending, from)) throw new Error('Window exchange unavailable');
    ports.answer({ exchangeId, ownerId: pending.initiator.ownerId, answer });
    pending.withdraw();
  }

  return { watch, offer, respond };
}
