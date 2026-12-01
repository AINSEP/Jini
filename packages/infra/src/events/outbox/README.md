# Outbox

Outbox delivery is at least once: a lease expiry, a timed-out handler or a crash between the effect
and `markDelivered` publishes the same event again. Worker lease fencing (optional claim tokens)
protects the delivery row, so host subscribers must deduplicate their own side effects. Commit a
completion record with database effects in the same transaction, or pass a stable event-and-handler
key to an external provider that supports idempotency. Without provider deduplication, an ambiguous
external delivery remains at least once.

Use `processOutbox` for an inline drain or `startOutboxDrainer` for background scheduling. Register
all real handlers before starting a drainer. Storage, the subscribed bus, clock, scheduler, random
source and logger are host-owned. See the [package guide](../../../README.md) for wiring.

The unused fenced queue, standalone subscriber helpers and independent serial pump were retired
in w2-120. Their contracts and test sources are recoverable through the
[cut log](../../../../../development/cut-log/w2-120.md).
