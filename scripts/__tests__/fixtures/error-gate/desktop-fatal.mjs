import { writeSync } from 'node:fs';
import { installFatalExceptionHandlers } from '../../../../packages/desktop-host/dist/logging.js';

const output = event => writeSync(1, `${JSON.stringify(event)}\n`);
const bindFatalEvents = ({ uncaught, rejected }) => {
  process.on('uncaughtException', uncaught);
  process.on('unhandledRejection', rejected);
  return () => { process.off('uncaughtException', uncaught); process.off('unhandledRejection', rejected); };
};

installFatalExceptionHandlers({
  bindFatalEvents,
  logger: { info() {}, warn() {}, error: entry => output({ notice: entry.message }) },
}, {
  reporter: { record: event => {
    output({ operation: event.operation, step: event.step, listeners: [
      process.listenerCount('uncaughtException'), process.listenerCount('unhandledRejection'),
    ] });
    return { errorId: 'ERR-AAAA-BBBB-CCCC-0001' };
  } },
});

const fault = new Error('private desktop crash canary');
if (process.argv[2] === 'rejection') {
  Promise.reject(fault);
} else {
  setImmediate(() => { throw fault; });
}
