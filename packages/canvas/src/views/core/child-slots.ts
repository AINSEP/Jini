import type { CanvasChildSlot, CanvasCatalog } from './document.js';

const list: CanvasChildSlot = { keys: ['children'], encode: nodes => ({ children: nodes.map(node => node.id) }) };
const single: CanvasChildSlot = {
  keys: ['child'],
  encode: nodes => nodes.length === 1 ? { child: nodes[0]!.id } : {},
};

const basicSlots: ReadonlyMap<string, CanvasChildSlot> = new Map([['Row', list], ['Column', list], ['Card', single], ['Button', single]]);

export function canvasChildSlot({ catalog, component }: { catalog: CanvasCatalog; component: string }): CanvasChildSlot | undefined {
  return catalog.childSlots?.get(component) ?? basicSlots.get(component);
}
