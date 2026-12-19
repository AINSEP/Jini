import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createEmailServer } from './rpc.mjs';

// Mail drivers are optional and installed by the host when this connector is enabled.
const resolve = createRequire(import.meta.url).resolve;
const load = name => import(pathToFileURL(resolve(name)).href);
const [{ ImapFlow }, { simpleParser }, { default: nodemailer }] = await Promise.all([
  load('imapflow'), load('mailparser'), load('nodemailer'),
]);

const env = {
  EMAIL_INBOX_CREDENTIAL: process.env.EMAIL_INBOX_CREDENTIAL,
  EMAIL_APPROVED_SEND_CREDENTIAL: process.env.EMAIL_APPROVED_SEND_CREDENTIAL,
};
delete process.env.EMAIL_INBOX_CREDENTIAL;
delete process.env.EMAIL_APPROVED_SEND_CREDENTIAL;

const server = await createEmailServer({
  env,
  drivers: {
    createClient: options => new ImapFlow(options),
    createTransport: options => nodemailer.createTransport(options),
    parseMime: simpleParser,
  },
});
await server.run({});
