# @jini-ai/rn-app-modules

Reusable React Native app modules for Jini hosts. The first module is a synthetic notifications
inbox and preferences surface with a universal contract, a member-scoped client, a persistence
port and a thin native view. The second is a universal Settings boundary over Jini's own settings
ledger; it has no native view yet.

There is **no root export**. Every public path is module-scoped:

| Import | Runtime | What it is |
|---|---|---|
| `@jini-ai/rn-app-modules/notifications/core` | universal | Contracts, trusted producer, member-scoped client, store port, page limits, inbox helpers |
| `@jini-ai/rn-app-modules/notifications/testing` | universal | Deterministic in-memory store, synthetic templates/clock/ids/digest, preview fixture |
| `@jini-ai/rn-app-modules/notifications` | React Native | Thin inbox/preferences view; needs host `react` and `react-native` |
| `@jini-ai/rn-app-modules/sync/core` | universal | Scoped offline-first replication contract and client: grant epochs, an outbox with canonical fingerprints, mutation-id dedupe with immutable receipts, revision conflicts and a resumable change feed with tombstones |
| `@jini-ai/rn-app-modules/sync/testing` | universal | Deterministic in-memory local and server hosts, barriers and fault injection for Sync contract tests |
| `@jini-ai/rn-app-modules/settings/core` | universal | App-facing Settings boundary over `@jini-ai/core/settings`: app allowlist, kill switch, host workspace/namespace mapping, member scoping, definition fence, revision-guarded writes, scoped change feed |
| `@jini-ai/rn-app-modules/settings/testing` | universal | Synthetic preview fixture, fake host authorizer and deterministic clock/ids for the Settings boundary |

The native entry is resolved only through the `react-native` export condition. Node and web
resolution refuse it; `react` and `react-native` are optional host peers, never dependencies.
The universal entries import neither.

## What ships

- **A trusted producer** (`createNotificationProducer`) that resolves template content, records
  one event per event id, and returns the first receipt for an exact replay. It is separate from
  the client.
- **A member-scoped client** (`createNotificationsClient`) bound to one app, environment and
  member at construction. It can list its inbox, mark items read and compare-and-set its
  preferences; no method accepts another scope.
- **A persistence port** (`NotificationsStore`) plus a deterministic in-memory implementation in
  `/notifications/testing`.
- **A thin controlled view** (`NotificationsInboxView`) that renders one inbox page and the
  member's persisted unread-only preference, with host-overridable theme and styles.
- **Injected seams**: a template source, a digest, a clock, an id generator and the store are all
  supplied by the host. A future external-channel provider or policy binds through the same
  producer dependency object and the scoped store port; this slice ships none.

Behavior the contract guarantees:

- An exact event replay returns the first result after intervening reads or preference changes;
  reusing an event id with different content is refused and writes nothing.
- Only an irreversible, host-supplied digest of the event identity is stored - never the raw
  template variables. A digest that returns its input is refused.
- Preferences are written by one atomic compare-and-set; a stale revision is refused with Jini's
  `RecordVersionConflictError` and no write.
- Mark-read is idempotent: a repeat returns the first timestamp with `changed: false`.
- Inbox pages are stable keyset pages, newest insertion first, bounded by `INBOX_MAX_PAGE_SIZE`,
  and a cursor only resumes its own partition.
- Every lookup is partitioned by app, environment and member. A miss in another partition
  returns the same not-found answer as an absent id.
- Stored and returned records are frozen snapshots; mutating a returned row throws instead of
  corrupting the store.
- The synthetic fixture is `preview`-only and holds a private in-memory store. It refuses `test`
  and `live` scopes at creation, in `clientFor`, and on every `producer.notify` call (the refusal
  rejects the returned promise before any digest, render or store effect). There is no push or
  email transport in this slice.
- The generated item id is canonicalized once: the stored row, the pagination sequence key, the
  event record and the receipt all carry the same id.
- The event digest is opaque. The producer only refuses a blank digest; a nonblank digest is
  compared and persisted byte for byte, so a digest with surrounding whitespace replays exactly.
  The preview digest keeps identity text in process memory and persists only its token.

Preferences live behind this module's own port with Jini's revision semantics. They are not a
second general settings ledger.

### Catching refusals

Most refusals extend `NotificationsError`. A stale preference revision is the exception: it is
Jini's `RecordVersionConflictError` (code `VERSION_CONFLICT`, with `expectedVersion` and
`currentVersion`), re-exported from `/notifications/core`. Catch
`error instanceof NotificationsError || error instanceof RecordVersionConflictError`, or branch
on `code`.

## Bind a host

The producer is trusted service code. The client and view run where the member is.

```ts
import { createNotificationProducer, createNotificationsClient } from '@jini-ai/rn-app-modules/notifications/core';
import { createInMemoryNotificationsStore, createSyntheticEventDigest, createSyntheticTemplateSource } from '@jini-ai/rn-app-modules/notifications/testing';

const store = createInMemoryNotificationsStore();
const scope = { appId: 'app-1', environment: 'test', memberId: 'member-1' } as const;
const clock = { nowMs: () => Date.now() };
const producer = createNotificationProducer({
  store,
  templates: createSyntheticTemplateSource(),
  digest: createSyntheticEventDigest(), // a host injects its established irreversible digest in production
  clock,
  newId: { newId: () => crypto.randomUUID() },
});
const client = createNotificationsClient({ store, scope, clock });

await producer.notify({
  scope, eventId: 'evt-1', templateId: 'welcome', variables: { name: 'Ada' }, category: 'account',
});
const page = await client.listInbox({ limit: 20 });
```

Replace the in-memory store with a durable `NotificationsStore` adapter in production, and keep
the producer on the server side of the host boundary.

Render the native view with the host's own React Native runtime:

```tsx
import { NotificationsInboxView } from '@jini-ai/rn-app-modules/notifications';

<NotificationsInboxView
  inbox={page}
  preferences={preferences}
  onMarkRead={itemId => void client.markRead({ itemId })}
  onLoadMore={() => void loadNextPage()}
  onSavePreferences={value => void client.setPreferences({ value, expectedRevision: preferences.revision })}
  theme={{ accentColor: '#2563eb' }}
/>
```

The view is controlled: it owns no store, transport or scope. A host that wants different chrome
passes `styles={{ container: { ... } }}` or its own theme colors.

## Test

```sh
pnpm -r run build   # the packed-entry cases import the built public entries
pnpm --filter @jini-ai/rn-app-modules run test
```

The suite exercises the public entry points: replay and conflict, concurrent replay,
cross-scope isolation, the preview boundary, atomic preference revision races, idempotent
mark-read, immutable rows and receipts, id-collision refusal, inherited template names, and
stable bounded pagination.
