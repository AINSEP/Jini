import { PhoneError, type PhoneElement } from './port.js';

function rectangle(value: string) {
  const match = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(value);
  if (!match) return;
  const x = Number(match[1]), y = Number(match[2]);
  return { x, y, width: Number(match[3]) - x, height: Number(match[4]) - y };
}

interface Node {
  attributes?: Record<string, string>;
  children?: Node[];
}

export function maestroHierarchy(json: string) {
  const root: Node | Node[] = JSON.parse(json);
  const elements: PhoneElement[] = [];
  function visit(node: Node) {
    const a = node.attributes ?? {};
    const bounds = rectangle(a.bounds ?? '');
    if (bounds) elements.push({
      label: a.text || a['accessibilityText'] || a['content-desc'] || '',
      role: a.class || a.type || '', bounds,
    });
    node.children?.forEach(visit);
  }
  if (Array.isArray(root)) root.forEach(visit);
  else visit(root);
  return elements;
}

export function center(elements: PhoneElement[], text: string) {
  const element = elements.find(e => e.label === text && e.bounds.width > 0 && e.bounds.height > 0);
  if (!element) throw new PhoneError('label_missing', 'No element has the requested label.');
  const { x, y, width, height } = element.bounds;
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
}
