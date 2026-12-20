export interface OwnerSurface {
  ownerId: string;
  windowId: string;
  appId?: string;
}

interface WindowMembership {
  currentSurface(surface: OwnerSurface): OwnerSurface;
  onRebind(listener: (surface: OwnerSurface) => void): () => void;
}

interface WindowExchangePorts<Answer> {
  /** The optional authenticated window binding used by this delivery service. */
  binding?: WindowMembership;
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

function canReceive<Card>(offer: WindowOffer<Card>, surface: OwnerSurface, followsRebind: boolean): boolean {
  const from = offer.initiator;
  // A window-private offer stays private and reachable when that same window joins an app.
  if (followsRebind && from.appId === undefined) return surface.ownerId === from.ownerId && surface.windowId === from.windowId;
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
      .filter(offer => canReceive(offer, surface, ports.binding !== undefined))
      // The initiating modal delivers its own copy of the direct card.
      .filter(offer => !(offer.direct && offer.initiator.windowId === surface.windowId))
      .map(offer => offer.render(surface.windowId));
  }

  function watch({ surface: input, signal, send }: WindowWatch<Card>): () => void {
    let surface = { ...input };
    const detach = () => {
      watchers.delete(notify);
      removeAbort();
      stopFollowing?.();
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
    if (signal.aborted || !active(surface)) return () => {};
    const removeAbort = onAbort(signal, detach);
    const stopFollowing = ports.binding?.onRebind(rebound => {
      // A membership change can only retarget this window for the same authenticated owner.
      if (rebound.windowId !== surface.windowId || rebound.ownerId !== surface.ownerId) return;
      surface = { ...rebound };
      notify();
    });
    watchers.add(notify);
    notify();
    return detach;
  }

  function active(surface: OwnerSurface): boolean {
    const current = ports.binding?.currentSurface(surface) ?? surface;
    // A caller holding an earlier surface may no longer offer or respond in its old scope.
    return current.appId === surface.appId && ports.isActive(surface);
  }

  function offer(input: WindowOffer<Card>): () => void {
    const { exchangeId, signal } = input;
    const initiator = { ...input.initiator };
    // Refuse to overwrite an existing binding even if the host passes the same exchange twice.
    if (offers.has(exchangeId)) throw new Error('Window exchange already offered');
    if (signal.aborted || !active(initiator)) return () => {};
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
    if (!pending || !active(from) || !canReceive(pending, from, ports.binding !== undefined)) throw new Error('Window exchange unavailable');
    ports.answer({ exchangeId, ownerId: pending.initiator.ownerId, answer });
    pending.withdraw();
  }

  return { watch, offer, respond };
}
