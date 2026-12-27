import type { ComputerElement, ComputerTarget } from './contracts.js';
import type { ComputerAction } from './driver.js';
import { clickRefusal, targetElement } from './policy.js';
import { inspect, windowKey, type CallState } from './session-state.js';
import { computerTools, type ComputerTool } from './tools.js';

export type ElementAction = 'click' | 'double_click' | 'type' | 'key' | 'scroll';

/** Ids are fresh tokens on every read, so identity is compared on everything else. */
function sameElement(prior: ComputerElement | undefined, current: ComputerElement | undefined) {
  if (!prior || !current) return false;
  return Boolean(current.id) && prior.depth === current.depth && prior.role === current.role &&
    prior.label === current.label && prior.description === current.description;
}

const controlName = ({ label, description, role }: ComputerElement) => label || description ? `"${label || description}"` : `the unnamed ${role}`;

/** How a refused click names its control; other operations keep their own messages. */
const clickPrefix = (operation: ComputerTool, prior: ComputerElement | undefined) =>
  operation === 'click' && prior ? `Refused to click ${controlName(prior)}: ` : '';

/** A refused click sends nothing, so control continues; its snapshot is already spent. */
function assertClickable(operation: ComputerTool, refused: string, subject: Parameters<typeof clickRefusal>[0]) {
  const reason = operation === 'click' ? clickRefusal(subject) : undefined;
  if (reason) throw new Error(refused + reason);
}

async function guardedElement(state: CallState, operation: ComputerTool, target: ComputerTarget, element: string) {
  const { session, handoff } = state;
  const previous = session.snapshots.get(windowKey(target));
  session.snapshots.delete(windowKey(target));
  const index = previous?.elements.findIndex(({ id }) => id === element) ?? -1;
  const prior = previous?.elements[index];
  const refused = clickPrefix(operation, prior);
  const current = await inspect(state, target, refused);
  const node = current.elements[index];
  if (!node || !sameElement(prior, node) || previous?.title !== current.title) {
    throw new Error(refused + 'The target changed. Read the window snapshot again.');
  }
  const app = session.apps.get(target.app)!;
  assertClickable(operation, refused, { snapshot: current, element: node, app });
  const verified = targetElement({ snapshot: current, id: node.id, operation, app });
  if (!verified) return handoff('The host could not establish that this control is safe.');
  await state.capture(target);
  state.signal.throwIfAborted();
  return verified.id;
}

function elementAction(operation: ElementAction, args: unknown, id: string): ComputerAction {
  const target = { kind: 'element', id } as const;
  switch (operation) {
    case 'click':
    case 'double_click': return { kind: operation, target };
    case 'type': return { kind: 'type', target, text: computerTools.type.input.parse(args).text };
    case 'key': return { kind: 'key', target, key: computerTools.key.input.parse(args).key };
    case 'scroll': {
      const { direction, amount } = computerTools.scroll.input.parse(args);
      return { kind: 'scroll', target, direction, amount };
    }
  }
}

export async function runElementAction(state: CallState, operation: ElementAction, raw: unknown, target: ComputerTarget) {
  const { session: { driver }, signal } = state;
  const args = computerTools[operation].input.parse(raw);
  const element = await guardedElement(state, operation, target, args.element);
  state.dispatched();
  await driver.act(target, elementAction(operation, args, element), signal);
  return { status: 'performed' };
}
