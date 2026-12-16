import { PhoneError, type PhoneElement } from './port.js';

function rectangle(value: string) {
  const match = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(value);
  if (!match) return;
  const x = Number(match[1]), y = Number(match[2]);
  return { x, y, width: Number(match[3]) - x, height: Number(match[4]) - y };
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decode(value: string) {
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (_, key: string) =>
    entities[key] ?? String.fromCodePoint(Number(key.slice(1).replace(/^x/, '0x'))));
}

// uiautomator emits flat attributes on each nested node. Keep document order for label taps.
export function androidHierarchy(xml: string) {
  const elements: PhoneElement[] = [];
  if (!xml.includes('<hierarchy')) throw new PhoneError('command_failed', 'No Android view hierarchy.');
  for (const [tag] of xml.matchAll(/<node\s[^>]*>/g)) {
    const attrs: Record<string, string> = {};
    for (const [, key, value] of tag.matchAll(/([\w-]+)="([^"]*)"/g)) attrs[key!] = decode(value!);
    const bounds = rectangle(attrs.bounds ?? '');
    if (bounds) elements.push({ label: attrs['content-desc'] || attrs.text || '', role: attrs.class ?? '', bounds });
  }
  return elements;
}

interface Node {
  attributes?: Record<string, string>;
  children?: Node[];
  AXLabel?: string;
  AXValue?: string;
  role?: string;
  type?: string;
  frame?: PhoneElement['bounds'];
}

export function iosHierarchy(json: string) {
  const root: Node | Node[] = JSON.parse(json);
  const elements: PhoneElement[] = [];
  function visit(node: Node) {
    const a = node.attributes ?? {};
    const bounds = node.frame ?? rectangle(a.bounds ?? '');
    if (bounds) elements.push({
      label: node.AXLabel || node.AXValue || a.text || a['accessibilityText'] || a['content-desc'] || '',
      role: node.role || node.type || a.class || a.type || '', bounds,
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
