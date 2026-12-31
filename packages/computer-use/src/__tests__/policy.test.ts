import { describe, expect, it } from 'vitest';
import type { ComputerElement, ComputerSnapshot } from '../contracts.js';
import { assertRestrictedPatterns, mayGrantComputerApp, requiresComputerHandoff, targetElement } from '../policy.js';
import { fakeElement } from '../testing/fake-driver.js';

const app = { id: 'a', name: 'Notes Editor', identity: 'invalid.example.editor' };
const snapshot = (elements: ComputerElement[], extra: Partial<ComputerSnapshot> = {}): ComputerSnapshot =>
  ({ title: 'Field notes', elements, complete: true, ...extra });
const accepted = (operation: string, element: ComputerElement) =>
  targetElement({ snapshot: snapshot([element]), id: element.id, operation, app })?.id === element.id;

const operations = ['click', 'double_click', 'type', 'key', 'scroll'];

describe('which elements accept which operations', () => {
  const textField = fakeElement('e', 'AXTextField', 'Draft', { textEntry: true });
  it.each([
    ['a text field', textField, ['click', 'double_click', 'type', 'key']],
    ['a row', fakeElement('e', 'AXRow', 'East'), ['click']],
    ['a list item', fakeElement('e', 'ListItem', 'East'), ['click']],
    ['a scroll area', fakeElement('e', 'AXScrollArea', 'Shifts'), ['scroll']],
    ['a data grid', fakeElement('e', 'DataGrid', 'Shifts'), ['scroll']],
    ['a button', fakeElement('e', 'AXButton', 'Bold'), ['click']],
    ['an image', fakeElement('e', 'AXImage', 'Bold'), []],
    ['a disabled text field', { ...textField, enabled: false }, []],
    ['a text field with unknown enablement', { id: 'e', role: 'AXTextField', label: 'Draft', depth: 0, textEntry: true }, []],
  ] as [string, ComputerElement, string[]][])('%s accepts only its own operations', (_name, element, allowed) => {
    expect(operations.filter((operation) => accepted(operation, element))).toEqual(allowed);
  });

  it('refuses an operation it has no rule for', () => {
    expect(accepted('drag', textField)).toBe(false);
  });
});

describe('screens and apps that are never operated', () => {
  const field = fakeElement('e', 'AXTextField', 'Draft', { textEntry: true });
  const type = (screen: ComputerSnapshot, target = app) => targetElement({ snapshot: screen, id: 'e', operation: 'type', app: target });

  it.each(['Sign in', 'Checkout', 'System Settings', 'ｐａｓｓｗｏｒｄ', 'Terminal'])('hands off on the protected title %s', (title) => {
    expect(requiresComputerHandoff(snapshot([field], { title }))).toBe(true);
    expect(type(snapshot([field], { title }))).toBeUndefined();
  });

  it.each([
    ['a protected label', fakeElement('other', 'AXGroup', 'Send')],
    ['a protected description', fakeElement('other', 'AXGroup', 'OK', { description: 'Administrator credentials' })],
    ['a secure field', fakeElement('other', 'AXGroup', '', { protected: true })],
  ])('hands off when the window holds %s', (_name, other) => {
    expect(requiresComputerHandoff(snapshot([field, other]))).toBe(true);
    expect(type(snapshot([field, other]))).toBeUndefined();
  });

  it.each(['Bin', 'Trash', 'Delete', 'Erase', 'Remove permanently'])('allows %s in app names, titles and ordinary text', (term) => {
    expect(mayGrantComputerApp({ ...app, name: `Notes ${term}` })).toBe(true);
    const screen = snapshot([
      field,
      fakeElement('other', 'AXStaticText', term, { description: `About ${term}` }),
    ], { title: `Notes ${term}` });
    expect(requiresComputerHandoff(screen)).toBe(false);
    expect(type(screen)).toBe(field);
  });

  it('refuses input on an incomplete tree', () => {
    expect(type(snapshot([field], { complete: false }))).toBeUndefined();
  });

  it('refuses input in a browser app and in web content', () => {
    expect(type(snapshot([field]), { id: 'a', name: 'Google Chrome', identity: 'com.google.Chrome' })).toBeUndefined();
    expect(type(snapshot([field, fakeElement('w', 'AXGroup', 'Page', { web: true })]))).toBeUndefined();
  });

  it.each([
    { name: 'Terminal', identity: 'com.apple.Terminal' },
    { name: 'Finder', identity: 'com.apple.finder' },
    { name: 'Keychain Access', identity: 'com.apple.keychainaccess' },
    { name: 'Cua Driver', identity: 'com.trycua.driver cua-driver' },
    { name: 'System Settings', identity: 'invalid.example.settings' },
    { name: 'Password Vault', identity: 'invalid.example.vault' },
  ])('never grants $name', ({ name, identity }) => {
    expect(mayGrantComputerApp({ id: 'a', name, identity })).toBe(false);
  });

  it('grants an ordinary app unless a host pattern matches its identity or name', () => {
    expect(mayGrantComputerApp(app)).toBe(true);
    expect(mayGrantComputerApp(app, [/example\.editor/iu])).toBe(false);
    expect(mayGrantComputerApp(app, [/notes editor/iu])).toBe(false);
  });

  it('rejects a stateful host pattern, which would match only every other call', () => {
    expect(() => assertRestrictedPatterns([/editor/giu])).toThrow(TypeError);
    expect(() => assertRestrictedPatterns([/editor/yu])).toThrow(TypeError);
    expect(() => assertRestrictedPatterns([/editor/iu])).not.toThrow();
  });
});

it.each(['Reset', 'Top up', 'Go live', 'Delete', 'Pay', 'Send'])('withholds the app control %s', label => {
  expect(accepted('click', fakeElement('e', 'AXButton', label))).toBe(false);
});
