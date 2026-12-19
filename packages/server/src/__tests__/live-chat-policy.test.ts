import { expect, it } from 'vitest';
import type { JiniKernelSecurity } from '../compose-jini-kernel.js';
import { lockMailbox } from '../live-chat-policy.js';

const cases: [JiniKernelSecurity, boolean, boolean][] = [
  [{ mode: 'host' }, true, false],
  [{ mode: 'host', singlePrincipal: false }, true, false],
  [{ mode: 'host', singlePrincipal: true }, true, true],
  [{ mode: 'sidecar-strict', host: '127.0.0.1', tokenEnvVar: 'TOKEN' }, false, false],
  [{ mode: 'jini-local', host: '0.0.0.0' }, false, false],
  [{ mode: 'jini-local', host: '127.0.0.1' }, true, true],
  [{ mode: 'jini-local', host: 'localhost' }, true, true],
  [{ mode: 'jini-local', host: '::1' }, true, true],
];

it.each(cases)('applies kernel security %j to process reuse and mail', (security, reuse, mail) => {
  const liveChats = { allow: true, mailbox: true, idleMs: 500 };
  const policy = lockMailbox({ security, liveChats }).liveChats ?? liveChats;
  expect(policy.idleMs).toBe(500);
  expect(policy.allow).toBe(reuse);
  expect(policy.allow && policy.mailbox).toBe(mail);
});
