import type { CanvasComponent, CanvasInstance, CanvasSnapshot } from '../contracts.js';
import type { CanvasHtmlPort, CanvasSourceNode } from '../ports.js';
import { validateComponent } from './component-html.js';
import { diagnosticLabel, rejectInput } from './input.js';
import { escapeText } from './screen.js';

function invalidSwap(name: string): never {
  return rejectInput('canvas.component.swap', `Choose a different, handle-free component without swaps for ${diagnosticLabel(name)}.`);
}

export function assertSwapTarget(definition: CanvasComponent, nodes: readonly CanvasSourceNode[], name: string): void {
  // A reusable replacement cannot introduce another dependency or duplicate addressable children.
  if (Object.values(definition.properties ?? {}).includes('swap') || nodes.some(node => node.handle !== undefined)) {
    invalidSwap(name);
  }
}

export interface SwapContent {
  html: string;
  openings: readonly number[];
}

export function swapRenderer(board: CanvasSnapshot, html: CanvasHtmlPort) {
  const replacements = new Map<string, SwapContent>();
  return (owner: CanvasComponent, name: string, targetId: string): SwapContent => {
    const target = board.components.find(row => row.id === targetId);
    // Check self-reference before consulting the shared cache since the owner varies by instance.
    if (!target || target.id === owner.id) invalidSwap(name);
    const cached = replacements.get(targetId);
    if (cached !== undefined) return cached;
    const nodes = validateComponent(target, html);
    assertSwapTarget(target, nodes, name);
    for (const variant of target.variants ?? []) {
      assertSwapTarget(target, validateComponent({ ...target, html: variant.html }, html), name);
    }
    const replacement = {
      html: target.html ?? escapeText(target.text),
      openings: nodes.flatMap(node => node.opening ? [node.opening.start] : []),
    };
    replacements.set(targetId, replacement);
    return replacement;
  };
}

export function swapReference(owner: CanvasComponent, instance: CanvasInstance, targetId: string): string | undefined {
  return Object.entries(owner.properties ?? {}).find(([name, type]) =>
    type === 'swap' && instance.props && Object.hasOwn(instance.props, name) && instance.props[name] === targetId,
  )?.[0];
}
