import { createDiscordChannel } from './channel.mjs';
import { serve } from './rpc.mjs';

const credential = process.env.JINI_DISCORD_CREDENTIAL;
const approved = process.env.JINI_DISCORD_APPROVED_TOOL === 'channel_deliver';
delete process.env.JINI_DISCORD_CREDENTIAL;
delete process.env.JINI_DISCORD_APPROVED_TOOL;
let grantAvailable = approved;

const channel = createDiscordChannel({
  readCredential: () => credential,
  approveDelivery() {
    // The host may set this once for a one-call process after its own write admission.
    const granted = grantAvailable;
    grantAvailable = false;
    return granted;
  },
});

const close = () => channel.close();
process.stdin.once('end', close);
process.once('SIGTERM', () => { close(); process.exit(0); });
await serve(channel).run({});
