import { describe, expect, it } from 'vitest';
import type { ComputerElement } from '../contracts.js';
import { fakeElement } from '../testing/index.js';
import { started, statuses, window } from './support.js';

/** A session whose window holds `elements`, already read once. */
async function reading(elements: ComputerElement[], title = 'Field notes') {
  const context = await started();
  context.driver.screen.elements = elements;
  context.driver.screen.title = title;
  await context.run('snapshot');
  return context;
}
const click = (context: Awaited<ReturnType<typeof started>>, element: string) => context.run('click', { ...window, element });
const sent = (id: string) => [{ kind: 'click', target: { kind: 'element', id } }];

describe('ordinary controls are clickable', () => {
  it.each([
    'AXButton', 'AXCheckBox', 'AXSwitch', 'AXMenuItem', 'AXMenuBarItem', 'AXMenuButton', 'AXPopUpButton',
    'AXDisclosureTriangle', 'Button', 'SplitButton', 'CheckBox', 'MenuItem', 'button', 'checkbox', 'switch', 'menuitem',
    'menuitemcheckbox', 'menuitemradio', 'push button', 'toggle button', 'check box', 'menu item', 'check menu item',
    'radio menu item',
  ])('clicks a %s', async (role) => {
    const context = await reading([fakeElement('e', role, 'Bold')]);
    await expect(click(context, 'e')).resolves.toEqual({ status: 'performed' });
    expect(context.driver.actions()).toEqual(sent('e'));
  });

  it.each(['Sign in', 'Log in', 'Sign-in with a work account'])('clicks the %s button without a prompt', async (label) => {
    const context = await reading([fakeElement('e', 'AXButton', label)]);
    await expect(click(context, 'e')).resolves.toEqual({ status: 'performed' });
    expect(context.ports.events.approvals).toEqual([]);
  });

  it.each(['binary', 'cabin', 'combine'])('clicks a control labeled %s', async (label) => {
    const context = await reading([fakeElement('e', 'AXButton', label)]);
    await expect(click(context, 'e')).resolves.toEqual({ status: 'performed' });
    expect(context.driver.actions()).toEqual(sent('e'));
  });

  it.each(['Apply', 'Done', 'Finish', 'Go ahead', 'Do it'])('clicks %s in an ordinary window', async (label) => {
    const context = await reading([fakeElement('e', 'AXButton', label)], 'Appearance');
    await expect(click(context, 'e')).resolves.toEqual({ status: 'performed' });
    expect(context.driver.actions()).toEqual(sent('e'));
  });

  it('clicks an ordinary button beside delete and send controls', async () => {
    const context = await reading([
      fakeElement('bold', 'AXButton', 'Bold'), fakeElement('del', 'AXMenuItem', 'Delete'), fakeElement('send', 'AXButton', 'Send'),
    ]);
    await expect(click(context, 'bold')).resolves.toEqual({ status: 'performed' });
  });

  it('clicks an unnamed checkbox and a window button named only by its description', async () => {
    const context = await reading([fakeElement('box', 'AXCheckBox', '')]);
    await expect(click(context, 'box')).resolves.toEqual({ status: 'performed' });
    const closing = await reading([fakeElement('x', 'AXButton', '', { description: 'close button AXCloseButton' })]);
    await expect(click(closing, 'x')).resolves.toEqual({ status: 'performed' });
  });
});

describe('clicks that need an approval card are refused, and control continues', () => {
  it.each([
    ...[
      'Delete', 'Move to Trash', 'Move to Bin', 'Move to Recycle Bin', 'Empty Bin', 'Bin',
      'Erase', 'Remove', 'Discard', 'Don’t Save', 'Clear All', 'Replace', 'Uninstall', 'Ｄｅｌｅｔｅ',
    ].map((label) => [label, 'delete']),
    ...['Buy Now', 'Pay', 'Purchase', 'Checkout', 'Place your order', 'Subscribe', 'Donate', 'Upgrade'].map((label) => [label, 'spend']),
    ...['Send', 'Submit', 'Publish', 'Post', 'Share'].map((label) => [label, 'send or publish']),
  ] as [string, string][])('refuses %s', async (label, reason) => {
    for (const role of ['AXButton', 'CheckBox', 'MenuItem']) {
      const context = await reading([fakeElement('e', role, label)]);
      const failure = await click(context, 'e').then(() => '', (error: Error) => error.message);
      expect(failure).toContain(`"${label}"`);
      expect(failure).toContain(reason);
      expect(failure).toContain('approval card');
      expect(context.driver.actions()).toEqual([]);
      expect(context.service.state().active).toBe(true);
      expect(statuses(context.ports).at(-1)).toEqual(['click', 'refused']);
    }
  });

  it.each(['Delete', 'Empty'])('refuses %s and keeps ordinary controls usable in a Bin window', async (label) => {
    const context = await reading([
      fakeElement('text', 'AXStaticText', 'Trash items are shown here'),
      fakeElement('action', 'AXButton', label),
      fakeElement('sort', 'AXButton', 'Sort by name'),
    ], 'Recycle Bin');
    await expect(click(context, 'action')).rejects.toThrow(new RegExp(`"${label}".*delete.*approval card`, 'u'));
    expect(context.driver.actions()).toEqual([]);
    expect(context.service.state().active).toBe(true);
    await context.run('snapshot');
    await expect(click(context, 'sort')).resolves.toEqual({ status: 'performed' });
    expect(context.driver.actions()).toEqual(sent('sort'));
  });

  it('reads the description as well as the label', async () => {
    const context = await reading([fakeElement('e', 'AXButton', 'OK', { description: 'Delete the file' })]);
    await expect(click(context, 'e')).rejects.toThrow('delete');
  });

  it.each(['OK', 'Yes', 'Confirm', 'Continue'])('refuses %s when the window asks about deleting', async (label) => {
    const context = await reading([
      fakeElement('text', 'AXStaticText', '', { value: 'Remove all 3 items?' }), fakeElement('e', 'AXButton', label),
    ]);
    await expect(click(context, 'e')).rejects.toThrow(new RegExp(`"${label}".*delete`, 'u'));
    expect(context.service.state().active).toBe(true);
  });

  it.each([
    { label: 'Apply', title: 'Remove selected user', prompt: '', reason: 'delete' },
    { label: 'Done', title: 'Settings', prompt: 'Subscribe to this plan?', reason: 'spend money' },
    { label: 'Finish', title: 'Publish changes?', prompt: '', reason: 'send or publish' },
    { label: 'Go ahead', title: 'Settings', prompt: 'Discard unsaved edits?', reason: 'delete' },
    { label: 'Do it', title: 'Settings', prompt: 'Share the document?', reason: 'send or publish' },
    { label: 'OK', title: 'Files', prompt: 'Delete 3 files?', reason: 'delete' },
  ])('refuses $label for a prompt to $reason and keeps Cancel clickable', async ({ label, title, prompt, reason }) => {
    const context = await reading([
      fakeElement('text', 'AXStaticText', '', { value: prompt }),
      fakeElement('answer', 'AXButton', label),
      fakeElement('cancel', 'AXButton', 'Cancel'),
    ], title);
    await expect(click(context, 'answer')).rejects.toThrow(new RegExp(`"${label}".*${reason}.*approval card`, 'u'));
    expect(context.driver.actions()).toEqual([]);
    expect(context.service.state().active).toBe(true);
    await context.run('snapshot');
    await expect(click(context, 'cancel')).resolves.toEqual({ status: 'performed' });
    expect(context.driver.actions()).toEqual(sent('cancel'));
  });

  it.each(['AXButton', 'MenuItem'])('refuses an unnamed %s', async (role) => {
    const context = await reading([fakeElement('e', role, '')]);
    await expect(click(context, 'e')).rejects.toThrow('has no name');
    expect(context.service.state().active).toBe(true);
  });

  it('accepts another click after a fresh snapshot', async () => {
    const context = await reading([fakeElement('del', 'AXButton', 'Delete'), fakeElement('bold', 'AXButton', 'Bold')]);
    await expect(click(context, 'del')).rejects.toThrow();
    await context.run('snapshot');
    await expect(click(context, 'bold')).resolves.toEqual({ status: 'performed' });
  });
});

describe('other refused clicks name the control and the reason', () => {
  it.each([
    ['a disabled button', [fakeElement('e', 'AXButton', 'Bold', { enabled: false })], 'not enabled'],
    ['an unsupported role', [fakeElement('e', 'AXImage', 'Bold')], 'AXImage'],
    ['web content', [fakeElement('e', 'AXButton', 'Bold', { web: true })], 'web'],
  ])('refuses %s', async (_what, elements, reason) => {
    const context = await reading(elements);
    await expect(click(context, 'e')).rejects.toThrow(new RegExp(`"Bold".*${reason}`, 'u'));
    expect(context.driver.actions()).toEqual([]);
    expect(context.service.state().active).toBe(true);
  });

  it('refuses on an incomplete tree', async () => {
    const context = await started();
    context.driver.screen.complete = false;
    await context.run('snapshot');
    await expect(click(context, 'toggle')).rejects.toThrow(/"Bold".*incomplete/u);
    expect(context.service.state().active).toBe(true);
  });
});

describe('protected screens still end control', () => {
  it.each([
    ['a secure field', fakeElement('p', 'AXTextField', 'Key', { protected: true })],
    ['a password button', fakeElement('p', 'AXButton', 'Show password')],
    ['a system settings menu item', fakeElement('p', 'AXMenuItem', 'System Settings')],
    ['password text outside a control', fakeElement('p', 'AXGroup', 'Enter your password')],
  ])('for %s', async (_what, other) => {
    const context = await reading([fakeElement('e', 'AXButton', 'Bold')]);
    context.driver.screen.elements.push(other);
    await expect(click(context, 'e')).rejects.toThrow(/"Bold".*protected screen.*Computer control has stopped/u);
    expect(context.service.state().active).toBe(false);
    expect(context.driver.actions()).toEqual([]);
  });
});
