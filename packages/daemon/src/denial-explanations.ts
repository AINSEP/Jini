/**
 * @file Lets the component that registered a tool say why its policy just refused a call.
 *
 * `ToolPolicy.authorize` answers only `'allow'` or `'deny'`, so a refusal for a reason that is not
 * a permission (no tab attached) reads as "denied by policy". This daemon-internal side table is
 * keyed by the registered descriptor object; a host that replaces the descriptor gets the bare
 * denial, never a wrong reason.
 */
import type { RunRef, ToolDescriptor } from '@jini-ai/core';

/** The wire code and text of an explained denial. */
export interface DenialExplanation {
  readonly errorCode: string;
  readonly error: string;
}

type Explain = (required: { run: RunRef }) => DenialExplanation | undefined;

const explanations = new WeakMap<ToolDescriptor, Explain>();

export function setDenialExplanation({ descriptor, explain }: { descriptor: ToolDescriptor; explain: Explain }, _optional = {}): void {
  explanations.set(descriptor, explain);
}

export function explainDenial({ descriptor, run }: { descriptor: ToolDescriptor; run: RunRef }, _optional = {}): DenialExplanation | undefined {
  return explanations.get(descriptor)?.({ run });
}
