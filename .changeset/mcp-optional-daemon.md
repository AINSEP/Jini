---
"@jini-ai/mcp": minor
---

**Breaking import move:** `openMailbox`, `createMailboxInbox`, `PeerMail`, `MailboxAddressState` and `MailboxInboxMessage` are no longer exported from `@jini-ai/mcp`. Import them from the daemon:

```ts
import { openMailbox, createMailboxInbox, type PeerMail, type MailboxAddressState, type MailboxInboxMessage } from '@jini-ai/daemon/live-chat/node';
```

`@jini-ai/daemon` is now an optional peer, so hosts that do not use the mailbox no longer need it. `jini-mcp mailbox` asks you to install it. `mailboxTools` stays on the root.
