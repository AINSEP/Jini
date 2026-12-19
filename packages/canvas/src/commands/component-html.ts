import type { CanvasComponent, CanvasComponentPropertyType } from '../contracts.js';
import { invalid, type Input } from './input.js';
import { escapeText } from './screen.js';

/** One `data-prop` element located in a definition's authored HTML. */
interface ComponentSlot {
  readonly name: string;
  readonly type: CanvasComponentPropertyType;
  /** Offsets of the whole opening tag, including its attributes. */
  readonly openStart: number;
  readonly openEnd: number;
  /** Offsets of the element's inner content; the end is resolved when its closing tag is reached. */
  readonly innerStart: number;
  innerEnd: number;
}

interface TagToken {
  readonly start: number;
  readonly end: number;
  readonly close: boolean;
  readonly name: string;
  readonly selfClosing: boolean;
}

interface TagAttribute {
  readonly name: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

const voidTags: ReadonlySet<string> = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

function attributeTokens(tag: string): readonly TagAttribute[] {
  const nameEnd = /^<[^\s/>]+/u.exec(tag)?.[0].length;
  if (!nameEnd) return [];
  const tokens = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu;
  tokens.lastIndex = nameEnd;
  const attributes: TagAttribute[] = [];
  for (let match = tokens.exec(tag); match; match = tokens.exec(tag)) {
    attributes.push({
      name: (match[1] ?? '').toLowerCase(), value: match[2] ?? match[3] ?? match[4] ?? '',
      start: match.index, end: tokens.lastIndex,
    });
  }
  return attributes;
}

// Keep non-tag markup out of slot recognition without losing source offsets.
export function skipNonTag(html: string, start: number): number {
  // A bare less-than in text is content, not a tag: only a name, close slash, or declaration starts one.
  if (!/[a-zA-Z/!?]/u.test(html[start + 1] ?? '')) return start + 1;
  if (html.startsWith('<!--', start)) {
    const end = html.indexOf('-->', start + 4);
    return end < 0 ? -1 : end + 3;
  }
  if (html.startsWith('<!', start) || html.startsWith('<?', start)) {
    const end = html.indexOf('>', start + 2);
    return end < 0 ? -1 : end + 1;
  }
  return start;
}

// Find the tag boundary without treating a quoted greater-than sign as markup.
export function closingBracket(html: string, start: number): number {
  let quote: string | undefined;
  for (let end = start + 1; end < html.length; end += 1) {
    const character = html[end]!;
    if (quote !== undefined) {
      if (character === quote) quote = undefined;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      return end;
    }
  }
  return -1;
}

/** Skips comments, declarations and raw text while respecting quoted attribute values. */
function tagToken(html: string, from: number): TagToken | undefined {
  let index = from;
  while (index < html.length) {
    const start = html.indexOf('<', index);
    if (start < 0) return undefined;
    const next = skipNonTag(html, start);
    if (next < 0) return undefined;
    if (next !== start) {
      index = next;
      continue;
    }
    const end = closingBracket(html, start);
    if (end < 0) return undefined;
    const body = html.slice(start + 1, end);
    const close = body.startsWith('/');
    const name = (/^\/?\s*([a-zA-Z][^\s/>]*)/u.exec(body)?.[1] ?? '').toLowerCase();
    return { start, end: end + 1, close, name, selfClosing: !close && /\/\s*$/u.test(body) };
  }
  return undefined;
}

function slotName(tag: string): string | undefined {
  const named = attributeTokens(tag).filter(row => row.name === 'data-prop');
  if (named.length > 1) invalid('A component element declares data-prop more than once. Details: canvas.component.duplicate-property-attribute');
  const name = named[0]?.value;
  if (named.length === 1 && !name) invalid('A component data-prop element needs a property name. Details: canvas.component.empty-property');
  return name;
}

function declared(properties: CanvasComponent['properties'], name: string): CanvasComponentPropertyType | undefined {
  return properties !== undefined && Object.hasOwn(properties, name) ? properties[name] : undefined;
}

function slotFor({ name, token, properties, nested }: {
  name: string; token: TagToken; properties: CanvasComponent['properties']; nested: boolean;
}): ComponentSlot {
  const type = declared(properties, name);
  if (!type) invalid(`The component HTML uses the property "${name}" without declaring its type. Details: canvas.component.undeclared-property`);
  if (nested) invalid(`The component property "${name}" cannot sit inside another property element. Details: canvas.component.nested-property`);
  const voidElement = voidTags.has(token.name) || token.selfClosing;
  if (type === 'text' && voidElement) invalid(`The text property "${name}" needs a non-void element with inner content. Details: canvas.component.text-property-void`);
  return { name, type, openStart: token.start, openEnd: token.end, innerStart: token.end, innerEnd: voidElement ? token.end : -1 };
}

function closeSlots({ stack, token }: { stack: { name: string; slot?: ComponentSlot }[]; token: TagToken }): void {
  const index = stack.map(row => row.name).lastIndexOf(token.name);
  if (index < 0) return;
  const unwound = stack.splice(index);
  if (unwound.slice(1).some(row => row.slot)) invalid('A component property element is not closed inside the element that opened it. Details: canvas.component.misnested-property');
  for (const row of unwound) {
    if (row.slot && row.slot.innerEnd < 0) row.slot.innerEnd = token.start;
  }
}

function validateSlots({ slots, properties }: {
  slots: readonly ComponentSlot[]; properties: CanvasComponent['properties'];
}): void {
  const names = new Set<string>();
  for (const slot of slots) {
    if (names.has(slot.name)) invalid(`The component HTML repeats the property "${slot.name}". Details: canvas.component.duplicate-property`);
    names.add(slot.name);
    if (slot.innerEnd < 0) invalid(`The component property "${slot.name}" needs an explicit closing tag. Details: canvas.component.unclosed-property`);
  }
  const unused = Object.keys(properties ?? {}).find(name => !names.has(name));
  if (unused) invalid(`The component declares the property "${unused}" but its HTML has no matching data-prop element. Details: canvas.component.unused-property`);
}

/** Locates and validates every `data-prop` slot in a definition's HTML. */
function componentSlots({ html, properties }: {
  html: string; properties?: CanvasComponent['properties'] | undefined;
}): readonly ComponentSlot[] {
  const slots: ComponentSlot[] = [];
  const stack: { name: string; slot?: ComponentSlot }[] = [];
  for (let token = tagToken(html, 0); token; token = tagToken(html, token.end)) {
    if (token.close) {
      closeSlots({ stack, token });
      continue;
    }
    const name = slotName(html.slice(token.start, token.end));
    const slot = name === undefined ? undefined : slotFor({ name, token, properties, nested: stack.some(row => row.slot !== undefined) });
    if (slot) slots.push(slot);
    if (token.selfClosing || voidTags.has(token.name)) continue;
    stack.push({ name: token.name, ...(slot && { slot }) });
  }
  validateSlots({ slots, properties });
  return slots;
}

/** Rejects a definition whose declared properties and HTML slots do not agree. */
export function validateComponent(definition: CanvasComponent): void {
  if (definition.html === undefined) {
    if (definition.properties !== undefined) invalid('A component declares properties only when it has HTML. Details: canvas.component.properties-without-html');
    return;
  }
  componentSlots({ html: definition.html, properties: definition.properties });
}

function withHidden({ tag, visible }: { tag: string; visible: boolean }): string {
  const hidden = attributeTokens(tag).filter(row => row.name === 'hidden').pop();
  if (visible) {
    if (!hidden) return tag;
    let start = hidden.start;
    while (start > 0 && /\s/u.test(tag[start - 1]!)) start -= 1;
    return tag.slice(0, start) + tag.slice(hidden.end);
  }
  if (hidden) return tag;
  const close = tag.endsWith('/>') ? tag.length - 2 : tag.length - 1;
  const before = tag.slice(0, close).replace(/\s+$/u, '');
  return `${before} hidden${tag.slice(before.length)}`;
}

interface SlotEdit {
  readonly start: number;
  readonly end: number;
  readonly html: string;
}

function slotEdit({ slot, value, source }: { slot: ComponentSlot; value: string | boolean; source: string }): SlotEdit | undefined {
  if (slot.type === 'text') {
    if (typeof value !== 'string') return undefined;
    return { start: slot.innerStart, end: slot.innerEnd, html: escapeText(value) };
  }
  if (typeof value !== 'boolean') return undefined;
  return { start: slot.openStart, end: slot.openEnd, html: withHidden({ tag: source.slice(slot.openStart, slot.openEnd), visible: value }) };
}

/** Fills a definition's `data-prop` slots with one instance's values, leaving defaults in place. */
export function renderComponentHtml({ html, properties, props }: {
  html: string; properties?: CanvasComponent['properties'] | undefined;
  props?: Readonly<Record<string, string | boolean>> | undefined;
}): string {
  const edits = componentSlots({ html, properties }).flatMap(slot => {
    const value = props !== undefined && Object.hasOwn(props, slot.name) ? props[slot.name] : undefined;
    const edit = value === undefined ? undefined : slotEdit({ slot, value, source: html });
    return edit ? [edit] : [];
  });
  return edits.sort((left, right) => right.start - left.start)
    .reduce((source, edit) => source.slice(0, edit.start) + edit.html + source.slice(edit.end), html);
}

/** Parses the declared property types of a component definition from command input. */
export function propertyTypes(input: Input): Readonly<Record<string, CanvasComponentPropertyType>> {
  const value = input.properties;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid('Expected a component property type object. Details: canvas.component.properties-object');
  const entries = Object.entries(value as Readonly<Record<string, unknown>>);
  const checked = entries.map(([name, type]) => {
    if (!name || name.length > 300 || /[\u0000-\u001f\u007f]/u.test(name)) invalid('Expected a stable component property name. Details: canvas.component.property-name');
    if (type !== 'text' && type !== 'boolean') invalid(`Expected text or boolean for the component property "${name}". Details: canvas.component.property-type`);
    return [name, type] as const;
  });
  // fromEntries defines own keys, so a property literally named __proto__ stays data.
  return Object.fromEntries(checked);
}
