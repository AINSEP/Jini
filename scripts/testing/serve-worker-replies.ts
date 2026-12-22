/**
 * Vitest gives each worker message 60 s to be answered. Repository scans are synchronous, and
 * back-to-back tests never return to the event loop, so their times add up and the answer goes
 * unread until the timer has fired: the run then fails with `Timeout calling "onTaskUpdate"`
 * although every test passed. One event-loop turn before each test reads the waiting answers.
 */
import { beforeEach } from 'vitest';

// Captured here because a test may install fake timers.
const { setImmediate } = globalThis;

beforeEach(() => new Promise<void>((resolve) => { setImmediate(resolve); }));
