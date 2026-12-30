/**
 * @file Lets the component that registered a tool say why its policy just refused a call.
 *
 * `ToolPolicy.authorize` answers only `'allow'` or `'deny'`, so a refusal for a reason that is not
 * a permission (no tab attached) reads as "denied by policy". The explanation travels on the
 * descriptor, so it follows a host's copy of it. The same way, a tool whose arguments name other
 * tools can say what discovery should publish of them for one run.
 */
import type { RunRef, ToolDescriptor } from '@jini-ai/core';

/** The wire code and text of an explained denial. */
export interface DenialExplanation {
  readonly errorCode: string;
  readonly error: string;
}

type Explain = (required: { run: RunRef }) => DenialExplanation | undefined;

// A symbol property and not a side table, so a host's `{ ...descriptor }` copy keeps the explanation.
// JSON and structuredClone skip symbol keys; core's registry listing and canonical JSON drop this one.
const EXPLAIN = Symbol.for('jini.denialExplanation');

/** The stock "no tab" refusal, named here so a host wording can replace exactly that one. */
export const NO_TAB_DENIAL = 'No browser tab is attached to this run, so this page action cannot run. This is not a permission refusal: ask the person to open or reload the app tab, then try again.';

export function setDenialExplanation({ descriptor, explain }: { descriptor: ToolDescriptor; explain: Explain }, _optional = {}): void {
  Object.defineProperty(descriptor, EXPLAIN, { value: explain, enumerable: true, configurable: true, writable: true });
}

export function hasDenialExplanation({ descriptor }: { descriptor: ToolDescriptor }, _optional = {}): boolean {
  return Reflect.get(descriptor, EXPLAIN) !== undefined;
}

export function explainDenial({ descriptor, run }: { descriptor: ToolDescriptor; run: RunRef }, _optional = {}): DenialExplanation | undefined {
  return (Reflect.get(descriptor, EXPLAIN) as Explain | undefined)?.({ run });
}

/** The argument contract discovery publishes for one run, in place of the registered one. */
export type LiveContract = Pick<ToolDescriptor, 'inputSchema' | 'inputExample'>;

type Publish = (required: { run: RunRef }) => LiveContract;

const PUBLISH = Symbol.for('jini.liveContract');

/** Discovery only: execution still validates against the registered schema. */
export function setLiveContract({ descriptor, publish }: { descriptor: ToolDescriptor; publish: Publish }, _optional = {}): void {
  Object.defineProperty(descriptor, PUBLISH, { value: publish, enumerable: true, configurable: true, writable: true });
}

export function liveContract({ descriptor, run }: { descriptor: ToolDescriptor; run: RunRef }, _optional = {}): LiveContract | undefined {
  return (Reflect.get(descriptor, PUBLISH) as Publish | undefined)?.({ run });
}
