import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mailboxAddress } from './credential.mjs';
import { replyHeaders } from './message.mjs';

const smtpModule = createRequire(import.meta.url).resolve('@jini-ai/platform/mail/smtp');
const { createNodemailerSmtpTransport } = await import(pathToFileURL(smtpModule).href);

function smtpConnection(createTransport, config) {
  return createTransport({
    ...config.smtp,
    connectionTimeout: 6_000,
    greetingTimeout: 5_000,
    socketTimeout: 10_000,
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
  });
}

async function whileConnected({ createTransport, config, signal }, work) {
  const timeout = AbortSignal.timeout(18_000);
  // Keep a bound even in hosts that omit a per-call cancellation signal.
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  deadline.throwIfAborted();
  const native = smtpConnection(createTransport, config);
  const close = () => native.close();
  deadline.addEventListener('abort', close, { once: true });
  try {
    return await work(native, deadline);
  } finally {
    deadline.removeEventListener('abort', close);
    close();
  }
}

export function verifyEmailSmtp(input) {
  return whileConnected(input, async (native, deadline) => {
    await native.verify();
    deadline.throwIfAborted();
  });
}

function recipientOf({ config, peer, text }) {
  const address = mailboxAddress(peer?.chatId);
  // Never send to the shared mailbox itself, and require an unambiguous direct recipient.
  if (!address || address !== peer.userId || address === config.address) return undefined;
  if (typeof text !== 'string' || !text.trim() || text.length > 1800) return undefined;
  return address;
}

function outcomeFor(error) {
  const status = error?.responseCode;
  // A temporary SMTP rejection explicitly confirms that the message was not accepted.
  if (Number.isInteger(status) && status >= 400 && status < 500) return { kind: 'confirmed-no-effect' };
  if ((Number.isInteger(status) && status >= 500 && status < 600) ||
    ['EAUTH', 'EENVELOPE', 'ETLS'].includes(error?.code)) return { kind: 'permanent-failure' };
  // Timeouts and unexpected receipts can happen after a server accepts a send.
  return { kind: 'uncertain' };
}

function sendWithReceipt({ config, native, deadline, id, thread, recipient, text, context }) {
  // The shared SMTP adapter owns the native send boundary. This scoped wrapper adds
  // transport-level threading, cancellation and an acceptance check before returning a receipt.
  const transport = createNodemailerSmtpTransport({
    ...config.smtp,
    nodemailer: {
      createTransport: () => ({
        async sendMail(mail) {
          const receipt = await native.sendMail({
            ...mail,
            ...thread,
            envelope: { from: config.address, to: [recipient] },
            messageId: id,
            signal: deadline,
          });
          if (receipt.accepted?.length !== 1 || receipt.messageId !== id) {
            throw new Error('The SMTP server did not confirm acceptance.');
          }
          return receipt;
        },
      }),
    },
  });
  return transport.sendMail({
    mail: {
      from: { address: config.address },
      to: { address: recipient },
      text,
      subject: thread.subject,
      headers: { 'Auto-Submitted': context ? 'auto-replied' : 'auto-generated' },
    },
  });
}

export async function deliverEmail({ config, peer, text, context, createTransport, signal, makeId = randomUUID }) {
  const recipient = recipientOf({ config, peer, text });
  if (!recipient) return { kind: 'permanent-failure' };
  let thread;
  try {
    thread = context === undefined ? { subject: 'Message' } : replyHeaders(context);
  } catch {
    // Invalid thread metadata is a deterministic refusal before opening a connection.
    return { kind: 'permanent-failure' };
  }
  // A fixed Message-ID domain keeps the receipt within the host's identifier limit.
  const id = '<' + makeId() + '@mail.local>';
  try {
    const receipt = await whileConnected({ createTransport, config, signal }, (native, deadline) =>
      sendWithReceipt({ config, native, deadline, id, thread, recipient, text, context }));
    return { kind: 'delivered', messageId: receipt.messageId, confirmation: 'accepted' };
  } catch (error) {
    return outcomeFor(error);
  }
}
