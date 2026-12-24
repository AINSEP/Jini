/** An error's name can be given any text, before or after its stack is written. Whatever form that
 * takes, none of it may be kept with the stack. */
import { describe, expect, it } from 'vitest';

import { redactThrownText, thrownMessages } from '../redaction.js';

const T = 'Please summarise my medical letter';
type Thrown = Error & { code?: string };
type Kind = new (message?: string) => Thrown;

/** The name is set after the stack is written. */
function named(name: string, message = 'Delivery failed'): Thrown {
  const error = new Error(message);
  Object.defineProperty(error, 'name', { value: name, writable: true, configurable: true });
  return error;
}

/** The name is on the class, so the stack is written with it. */
function born(name: string, message = 'Delivery failed', Base: Kind = Error): Thrown {
  class Born extends Base {}
  Born.prototype.name = name;
  return new Born(message);
}

/** `error` with its stack written, and then `changes`. */
function later(error: Thrown, changes: { name?: string; message?: string }): Thrown {
  void error.stack;
  return Object.assign(error, changes);
}

function stackless(error: Thrown): Thrown {
  return Object.defineProperty(error, 'stack', { value: undefined, writable: true, configurable: true });
}

const safe = { name: 'SafeError' };
const classNamed = (): Thrown => {
  const holder = { [T]: class extends Error {} };
  return new (holder[T] as Kind)('Delivery failed');
};

const forms: ReadonlyArray<readonly [string, () => unknown]> = [
  ['name assigned after construction', () => named(T)],
  ['name on the class', () => born(T)],
  ['name on the class, empty message', () => born(T, '')],
  ['name assigned, empty message', () => named(T, '')],
  ['name later safe', () => later(born(T), safe)],
  ['name and message later changed', () => later(born(T), { ...safe, message: 'other words' })],
  ['name later safe, empty message', () => later(born(T, ''), safe)],
  ['message also inside the name', () => born(`${T} Delivery failed`)],
  ['message inside the name, name later safe', () => later(born(`Delivery failed ${T}`), safe)],
  ['message is a letter of the name', () => born(T, 'a')],
  ['colon and message inside the name', () => born(`Letter: Delivery failed: ${T}`)],
  ['colon, name later safe', () => later(born(`Letter: ${T}`), safe)],
  ['colon, name later its own start', () => later(born(`Letter: ${T}`), { name: 'Letter' })],
  ['colon and message, name later safe', () => later(born(`Letter: Delivery failed: ${T}`), safe)],
  ['colon and message, name later its own start', () => later(born(`Letter: Delivery failed\n${T}`), { name: 'Letter' })],
  ['colon, name later safe, empty message', () => later(born(`Letter: ${T}`, ''), safe)],
  ['two lines', () => born(`Letter\n${T}`)],
  ['two lines, name later safe', () => later(born(`Letter\n${T}`), safe)],
  ['two lines, name later safe, empty message', () => later(born(`Letter\n${T}`, ''), safe)],
  ['two lines, name later its first, empty message', () => later(born(`Letter\n${T}`, ''), { name: 'Letter' })],
  ['shaped like a frame', () => born(`    at ${T} (/a.js:1:1)`)],
  ['shaped like a frame, later changed', () => later(born(`    at ${T} (/a.js:1:1)`), { ...safe, message: 'x y' })],
  ['shaped like a frame, later safe, empty message', () => later(born(`    at ${T} (/a.js:1:1)`, ''), safe)],
  ['safe start and a bracket', () => born(`TypeError [${T}]`)],
  ['bracket part, later safe', () => later(born(`Safe [${T}]`), { name: 'Safe' })],
  ['cause', () => new Error('outer', { cause: born(T) })],
  ['cause, name assigned', () => new Error('outer', { cause: named(T) })],
  ['cause, empty message', () => new Error('outer', { cause: born(T, '') })],
  ['cause, no stack', () => new Error('outer', { cause: stackless(born(T)) })],
  ['cause, no stack, empty message', () => new Error('outer', { cause: stackless(born(T, '')) })],
  ['cause, name later its own start', () => new Error('outer', { cause: later(born(`Letter: ${T}`), { name: 'Letter' }) })],
  ['cause that is a plain object', () => new Error('outer', { cause: { name: T, message: 'Delivery failed' } })],
  ['cause that is a plain object, no message', () => new Error('outer', { cause: { name: T } })],
  ['cause of a cause', () => new Error('outer', { cause: new Error('middle', { cause: born(T) }) })],
  ['cause with text as its code', () => new Error('outer', { cause: Object.assign(stackless(new Error('')), { code: T }) })],
  ['aggregate member', () => new AggregateError([born(T), named(T, 'second')], 'many')],
  ['aggregate member, no stack or message', () => new AggregateError([stackless(born(T, ''))], 'many')],
  ['aggregate itself', () => Object.assign(new AggregateError([new Error('m')], 'many'), { name: T })],
  ['name getter', () => {
    class Got extends Error { override get name() { return T; } }
    return new Got('Delivery failed');
  }],
  ['name getter that changes', () => {
    let reads = 0;
    class Got extends Error { override get name() { return reads++ % 2 ? T : 'SafeError'; } }
    return new Got('Delivery failed');
  }],
  ['name getter that now throws', () => {
    const error = later(born(T), {});
    Object.defineProperty(error, 'name', { get() { throw new Error('no'); } });
    return error;
  }],
  ['DOMException', () => new DOMException('Delivery failed', T)],
  ['plain object with a written stack', () => ({ name: T, message: 'Delivery failed', stack: `${T}: Delivery failed\n    at x (/srv/a.js:1:1)` })],
  ['class name', classNamed],
  ['class name, name safe', () => Object.assign(classNamed(), safe)],
  ['text as the code', () => Object.assign(new Error('Delivery failed'), { code: T })],
  ['subclass of TypeError', () => born(T, 'Delivery failed', TypeError)],
  ['very long name', () => born(`${'word '.repeat(2000)}${T}`)],
  ['no-break spaces', () => born(T.replaceAll(' ', '\u00a0'))],
  ['Error and a colon in front', () => born(`Error: ${T}`)],
  ['Error and a colon in front, name later Error', () => later(born(`Error: ${T}`), { name: 'Error' })],
];

describe('text in an error name', () => {
  it.each(forms)('is not kept: %s', (_form, thrown) => {
    const error = thrown();
    const kept = [redactThrownText({ error }), redactThrownText({ error }, { causes: false }), thrownMessages({ error })];
    expect(JSON.stringify(kept)).not.toContain('summarise');
  });

  it('keeps the current message and the frames when a stack opens with something else', () => {
    const error = later(born(`Letter: ${T}`), { name: 'Letter' });
    expect(redactThrownText({ error }).stack).toMatch(/^Error: Delivery failed\n\s+at /);
  });

  it.each([
    ['a name set after the stack was written', 'Error: no plan\n    at plan (/app/plan.ts:1:2)'],
    ['a code', 'TypeError [ERR_INVALID_ARG_TYPE]: no plan\n    at plan (/app/plan.ts:1:2)'],
    ['text under the frames', 'PlanError: no plan\n    at plan (/app/plan.ts:1:2)\nFrom an earlier event:'],
    ['a frame cut by a length limit', 'PlanError: no plan\n    at plan (/app/plan.ts:1:2)\n    at run (/app/ru'],
    ['no header', 'plan@https://app.invalid/a.js:1:2\nglobal code@https://app.invalid/a.js:3:4\nmap@[native code]\n[native code]\n'],
  ])('keeps a stack as written: %s', (_form, stack) => {
    const error = Object.assign(new Error('no plan'), { name: 'PlanError', stack });
    expect(redactThrownText({ error }).stack).toBe(stack);
  });

  it('keeps the frames of a rewritten stack whose last line was cut', () => {
    const stack = 'Ordinary words: older\n    at plan (/app/plan.ts:1:2)\n    at run (/app/ru';
    const error = Object.assign(new Error('no plan'), { stack });
    expect(redactThrownText({ error }).stack).toBe('Error\n    at plan (/app/plan.ts:1:2)\n    at run (/app/ru');
  });
});
