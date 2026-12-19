import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PAGE_CAPABILITIES, executePageCapability, projectElementState, type FindElementsResult, type PageDriver } from '../index.js';
import { MAX_AGENT_LABEL_LENGTH } from '../guards.js';
import { DEFAULT_HIGHLIGHT_MS, MAX_HIGHLIGHT_MS, MAX_STATEFUL_ELEMENTS } from '../page-executor.js';
import type {
  AgentElementDescriptor,
  AgentElementRawState,
  FieldDescriptor,
} from '@jini-ai/core/agent-handles';

const ELEMENTS: AgentElementDescriptor[] = [
  { handle: 'add-task-button', role: 'button', label: 'Submit the new task', labelTruncated: false, page: 'sunday-list' },
  { handle: 'new-task-input', role: 'field', label: 'Text of the new task', labelTruncated: false, page: 'sunday-list' },
  { handle: 'task-water-plants', role: 'checkbox', label: 'Task: Water the window plants', labelTruncated: false, page: 'sunday-list' },
  { handle: 'account-password', role: 'field', label: 'Account password', labelTruncated: false, page: 'sunday-list' },
];

const FIELDS: Record<string, FieldDescriptor | null> = {
  'new-task-input': { type: 'text', name: 'task' },
  'account-password': { type: 'password', autocomplete: 'current-password', name: 'password' },
  'add-task-button': null,
};

/** A driver that records calls and never touches a DOM — the point of the port. */
function createFakeDriver(overrides: Partial<PageDriver> = {}) {
  const driver: PageDriver = {
    findElements: vi.fn(async (_required, filter = {}) => {
      const query = filter.query?.toLowerCase();
      return ELEMENTS.filter((element) => {
        if (filter.role !== undefined && element.role !== filter.role) return false;
        if (query === undefined) return true;
        return element.handle.toLowerCase().includes(query)
          || element.label.toLowerCase().includes(query);
      });
    }),
    listPages: vi.fn(async () => [
      { id: 'sunday-list', label: 'Sunday List' },
      { id: 'notes', label: 'Notes' },
    ]),
    describeField: vi.fn(async ({ handle }: { handle: string }) => FIELDS[handle] ?? null),
    highlight: vi.fn(async () => undefined),
    scrollTo: vi.fn(async () => undefined),
    click: vi.fn(async () => undefined),
    fill: vi.fn(async () => undefined),
    selectOption: vi.fn(async () => undefined),
    navigate: vi.fn(async () => undefined),
    ...overrides,
  };
  return driver;
}

let driver: PageDriver;
beforeEach(() => {
  driver = createFakeDriver();
});

describe('executePageCapability — dispatch', () => {
  it('refuses an id that is not in the manifest', async () => {
    await expect(executePageCapability({ driver, capabilityId: 'page.evaluate', input: {} })).rejects.toThrow(
      /unknown page capability: page\.evaluate/,
    );
    // Nothing may reach the page on an unknown id.
    expect(driver.findElements).not.toHaveBeenCalled();
    expect(driver.click).not.toHaveBeenCalled();
  });

  it('refuses a chat capability routed to the page executor', async () => {
    await expect(executePageCapability({ driver, capabilityId: 'chat.send_message', input: { prompt: 'hi' } }))
      .rejects.toThrow(/unknown page capability/);
  });
});

describe('executePageCapability — schema enforcement', () => {
  it('rejects unknown arguments rather than silently ignoring them', async () => {
    // The manifests have always advertised additionalProperties:false; nothing enforced it, so a
    // misspelled argument became a missing one with no signal.
    await expect(
      executePageCapability({ driver, capabilityId: 'page.highlight', input: { handle: 'add-task-button', bogus: 1 } }),
    ).rejects.toThrow(/unknown argument: bogus/);
    expect(driver.highlight).not.toHaveBeenCalled();
  });

  it('lists several unknown arguments, sorted', async () => {
    await expect(
      executePageCapability({ driver, capabilityId: 'page.click', input: { handle: 'add-task-button', zeta: 1, alpha: 2 } }),
    ).rejects.toThrow(/unknown arguments: alpha, zeta/);
  });

  it('rejects a missing required argument', async () => {
    await expect(executePageCapability({ driver, capabilityId: 'page.click', input: {} })).rejects.toThrow(/"handle" is required/);
    await expect(executePageCapability({ driver, capabilityId: 'page.fill', input: { handle: 'new-task-input' } }))
      .rejects.toThrow(/"text" is required/);
  });

  it('embeds the capability\'s input schema in every validation-error message, so a caller can self-correct in the same turn instead of a separate describe_tool round trip', async () => {
    await expect(executePageCapability({ driver, capabilityId: 'page.fill', input: { handle: 'new-task-input' } }))
      .rejects.toThrow(/Expected input: \{"type":"object".*"required":\["handle","text"\]/);
  });

  it('the embedded schema is the exact capability inputSchema, not a hand-summarized approximation', async () => {
    let message = '';
    try {
      await executePageCapability({ driver, capabilityId: 'page.click', input: {} });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    const clickCapability = PAGE_CAPABILITIES.find((c) => c.id === 'page.click')!;
    expect(message).toContain(`Expected input: ${JSON.stringify(clickCapability.inputSchema)}`);
  });

  it('embeds the schema on an unknown-argument refusal too, not only on missing/wrong-type', async () => {
    await expect(
      executePageCapability({ driver, capabilityId: 'page.highlight', input: { handle: 'add-task-button', bogus: 1 } }),
    ).rejects.toThrow(/Expected input: \{"type":"object"/);
  });

  it('rejects an argument of the wrong type', async () => {
    await expect(executePageCapability({ driver, capabilityId: 'page.click', input: { handle: 42 } }))
      .rejects.toThrow(/"handle" must be a string, received number/);
    await expect(
      executePageCapability({ driver, capabilityId: 'page.highlight', input: { handle: 'add-task-button', durationMs: 'soon' } }),
    ).rejects.toThrow(/"durationMs" must be a number, received string/);
  });

  it('rejects a value outside a declared enum', async () => {
    await expect(executePageCapability({ driver, capabilityId: 'page.find_elements', input: { role: 'admin' } }))
      .rejects.toThrow(/"role" must be one of: button, checkbox/);
  });

  it('prefixes errors with the capability id so a caller knows what failed', async () => {
    await expect(executePageCapability({ driver, capabilityId: 'page.click', input: {} })).rejects.toThrow(/^page\.click: /);
  });
});

describe('page.find_elements', () => {
  it('returns every published element with pages and an untrusted-content label', async () => {
    const result = await executePageCapability({ driver, capabilityId: 'page.find_elements', input: {} }) as {
      elements: unknown[];
      pages: { id: string; label: string }[];
      untrustedFields: string[];
    };
    expect(result.elements).toHaveLength(ELEMENTS.length);
    expect(result.pages).toEqual([
      { id: 'sunday-list', label: 'Sunday List' },
      { id: 'notes', label: 'Notes' },
    ]);
    expect(result.untrustedFields).toContain('elements[].label');
    expect(result.untrustedFields).toContain('pages[].label');
  });

  it('passes a role filter through to the driver', async () => {
    const result = await executePageCapability({ driver, capabilityId: 'page.find_elements', input: { role: 'checkbox' } }) as {
      elements: { handle: string }[];
    };
    expect(result.elements.map((element) => element.handle)).toEqual(['task-water-plants']);
    expect(driver.findElements).toHaveBeenCalledWith({}, { role: 'checkbox' });
  });

  it('passes a query filter through to the driver', async () => {
    const result = await executePageCapability({ driver, capabilityId: 'page.find_elements', input: { query: 'water' } }) as {
      elements: { handle: string }[];
    };
    expect(result.elements.map((element) => element.handle)).toEqual(['task-water-plants']);
    expect(driver.findElements).toHaveBeenCalledWith({}, { query: 'water' });
  });

  it('omits absent filters rather than passing undefined', async () => {
    await executePageCapability({ driver, capabilityId: 'page.find_elements', input: {} });
    expect(driver.findElements).toHaveBeenCalledWith({}, {});
  });

  it('normalizes page-authored labels before returning them', async () => {
    const hostile = createFakeDriver({
      findElements: vi.fn(async () => [{
        handle: 'sneaky',
        role: 'button' as const,
        // Control characters and a bidi override, which can make text read differently from
        // how it renders — and it arrives here as if the host had written it.
        label: `Delete\u202Eaccount\u0007  everything   ${'x'.repeat(400)}`,
        labelTruncated: false,
        page: 'sunday-list',
      }]),
    });
    const result = await executePageCapability({ driver: hostile, capabilityId: 'page.find_elements', input: {} }) as {
      elements: { label: string; labelTruncated: boolean }[];
    };
    const label = result.elements[0]!;
    expect(label.label).not.toMatch(/[\u0000-\u001F\u202A-\u202E]/);
    expect(label.labelTruncated).toBe(true);
    expect(label.label.length).toBeLessThanOrEqual(200);
  });
});

describe('page.highlight', () => {
  it('applies the default duration when none is given', async () => {
    const result = await executePageCapability({ driver, capabilityId: 'page.highlight', input: { handle: 'add-task-button' } });
    expect(result).toEqual({ highlighted: 'add-task-button', durationMs: DEFAULT_HIGHLIGHT_MS });
    expect(driver.highlight).toHaveBeenCalledWith({ handle: 'add-task-button', durationMs: DEFAULT_HIGHLIGHT_MS });
  });

  it('honours a duration within the cap', async () => {
    await executePageCapability({ driver, capabilityId: 'page.highlight', input: { handle: 'add-task-button', durationMs: 500 } });
    expect(driver.highlight).toHaveBeenCalledWith({ handle: 'add-task-button', durationMs: 500 });
  });

  it('clamps an excessive duration instead of leaving a permanent mark', async () => {
    // highlight is classified `read` precisely because it is transient; an unbounded duration
    // would quietly make it a change of appearance.
    const result = await executePageCapability({ driver, capabilityId: 'page.highlight', input: {
      handle: 'add-task-button',
      durationMs: 10_000_000,
    } });
    expect(result).toEqual({ highlighted: 'add-task-button', durationMs: MAX_HIGHLIGHT_MS });
  });

  it('falls back to the default for a nonpositive finite duration', async () => {
    // A nonpositive request cannot leave a permanent mark; defaulting keeps the marker transient.
    for (const durationMs of [0, -5]) {
      vi.mocked(driver.highlight).mockClear();
      await executePageCapability({ driver, capabilityId: 'page.highlight', input: { handle: 'add-task-button', durationMs } });
      const [{ durationMs: applied }] = vi.mocked(driver.highlight).mock.calls[0]!;
      expect(applied).toBe(DEFAULT_HIGHLIGHT_MS);
    }
  });

  it.each([NaN, Infinity, -Infinity])('rejects non-finite duration %s without leaving a permanent mark', async (durationMs) => {
    // A non-finite request is a caller bug, never "as long as possible"; schema validation refuses it.
    const capability = PAGE_CAPABILITIES.find((entry) => entry.id === 'page.highlight')!;
    await expect(executePageCapability({ driver, capabilityId: capability.id, input: { handle: 'add-task-button', durationMs } }))
      .rejects.toThrow(`page.highlight: "durationMs" must be a number, received ${String(durationMs)}. Expected input: ${JSON.stringify(capability.inputSchema)}`);
    expect(driver.highlight).not.toHaveBeenCalled();
  });
});

describe('page.scroll_to and page.click', () => {
  it('scrolls the surviving clicked control after the surface settles', async () => {
    const order: string[] = [];
    const observing = createFakeDriver({
      click: vi.fn(async () => { order.push('click'); }),
      settle: vi.fn(async () => { order.push('settle'); }),
      scrollTo: vi.fn(async () => { order.push('scroll'); }),
    });
    await executePageCapability({ driver: observing, capabilityId: 'page.click', input: { handle: 'add-task-button' } });
    expect(order).toEqual(['click', 'settle', 'scroll']);
    expect(observing.scrollTo).toHaveBeenCalledWith({ handle: 'add-task-button' });
  });

  it('uses the exact handle lookup when the host can provide it', async () => {
    const hasUniqueHandle = vi.fn(async ({ handle }: { handle: string }) => handle === 'add-task-button');
    const observing = createFakeDriver({ findElements: vi.fn(async () => []), hasUniqueHandle });
    await executePageCapability({
      driver: observing, capabilityId: 'page.click', input: { handle: 'add-task-button' },
    }, { signal: new AbortController().signal });
    expect(hasUniqueHandle).toHaveBeenCalledWith({ handle: 'add-task-button' });
    expect(observing.scrollTo).toHaveBeenCalledWith({ handle: 'add-task-button' });
    expect(observing.findElements).not.toHaveBeenCalled();
  });

  it('does not try to scroll a target removed by its click', async () => {
    const removed = createFakeDriver({
      click: vi.fn(async () => { removed.findElements = vi.fn(async () => []); }),
    });
    await expect(executePageCapability({ driver: removed, capabilityId: 'page.click', input: { handle: 'add-task-button' } }))
      .resolves.toEqual({ clicked: 'add-task-button' });
    expect(removed.scrollTo).not.toHaveBeenCalled();
  });

  it('reports expansion even when a disclosure keeps the same label and text', async () => {
    const observing = createFakeDriver({ describeState: vi.fn()
      .mockResolvedValueOnce({ text: 'Details', expanded: false, visible: true })
      .mockResolvedValueOnce({ text: 'Details', expanded: true, visible: true }) });
    await expect(executePageCapability({ driver: observing, capabilityId: 'page.click', input: { handle: 'add-task-button' } }))
      .resolves.toMatchObject({ before: { expanded: false }, after: { expanded: true, visible: true }, targetChanged: true });
  });

  it('scrolls to a handle', async () => {
    expect(await executePageCapability({ driver, capabilityId: 'page.scroll_to', input: { handle: 'add-task-button' } }))
      .toEqual({ scrolledTo: 'add-task-button' });
    expect(driver.scrollTo).toHaveBeenCalledWith({ handle: 'add-task-button' });
  });

  it('clicks a handle', async () => {
    expect(await executePageCapability({ driver, capabilityId: 'page.click', input: { handle: 'add-task-button' } }))
      .toEqual({ clicked: 'add-task-button' });
    expect(driver.click).toHaveBeenCalledWith({ handle: 'add-task-button' });
  });

  it('propagates a driver failure rather than reporting success', async () => {
    const failing = createFakeDriver({
      click: vi.fn(async () => { throw new Error('no element published as "gone"'); }),
    });
    await expect(executePageCapability({ driver: failing, capabilityId: 'page.click', input: { handle: 'gone' } }))
      .rejects.toThrow(/no element published as "gone"/);
  });
});

describe('handle validation', () => {
  it('refuses anything that could escape the attribute selector, before touching the page', async () => {
    for (const handle of ['a"],script', "a']", 'a b', '*', 'a:hover', 'UPPER', '-leading', 'a\\']) {
      await expect(executePageCapability({ driver, capabilityId: 'page.click', input: { handle } }))
        .rejects.toThrow(/must be a published element handle/);
    }
    // The refusal is policy, not something a driver is trusted to re-implement.
    expect(driver.click).not.toHaveBeenCalled();
  });

  it('applies to every element-addressed verb', async () => {
    for (const id of ['page.highlight', 'page.scroll_to', 'page.click']) {
      await expect(executePageCapability({ driver, capabilityId: id, input: { handle: 'bad selector' } }))
        .rejects.toThrow(/must be a published element handle/);
    }
    await expect(executePageCapability({ driver, capabilityId: 'page.fill', input: { handle: 'bad selector', text: 'x' } }))
      .rejects.toThrow(/must be a published element handle/);
  });
});

describe('page.fill', () => {
  it('fills an ordinary text field', async () => {
    expect(await executePageCapability({ driver, capabilityId: 'page.fill', input: { handle: 'new-task-input', text: 'buy milk' } }))
      .toEqual({ filled: 'new-task-input' });
    expect(driver.fill).toHaveBeenCalledWith({ handle: 'new-task-input', text: 'buy milk' });
  });

  it('refuses a credential field even though it carries a valid handle', async () => {
    // Tagging a password box does not make it fillable — this is the case a pure allowlist misses.
    await expect(
      executePageCapability({ driver, capabilityId: 'page.fill', input: { handle: 'account-password', text: 'hunter2' } }),
    ).rejects.toThrow(/refusing to fill "account-password": this field type can never be filled/);
    expect(driver.fill).not.toHaveBeenCalled();
  });

  it('refuses a handle that does not resolve to a field', async () => {
    await expect(executePageCapability({ driver, capabilityId: 'page.fill', input: { handle: 'add-task-button', text: 'x' } }))
      .rejects.toThrow(/"add-task-button" is not a fillable field/);
    expect(driver.fill).not.toHaveBeenCalled();
  });

  it('asks the page what the field is before writing to it', async () => {
    await executePageCapability({ driver, capabilityId: 'page.fill', input: { handle: 'new-task-input', text: 'x' } });
    expect(driver.describeField).toHaveBeenCalledWith({ handle: 'new-task-input' });
  });

  it('allows an empty string, which is how a field is cleared', async () => {
    await executePageCapability({ driver, capabilityId: 'page.fill', input: { handle: 'new-task-input', text: '' } });
    expect(driver.fill).toHaveBeenCalledWith({ handle: 'new-task-input', text: '' });
  });
});

describe('page.select_option', () => {
  it('passes the chosen option to the driver and echoes it back, defaulting selected to true', async () => {
    const result = await executePageCapability({ driver, capabilityId: 'page.select_option', input: {
      handle: 'new-task-input',
      option: 'Engineer',
    } });
    expect(driver.selectOption).toHaveBeenCalledWith({ handle: 'new-task-input', option: 'Engineer' }, { selected: true });
    expect(result).toMatchObject({ selected: 'new-task-input', option: 'Engineer', optionSelected: true });
  });

  it('passes an explicit selected: false through to the driver and echoes it back', async () => {
    const result = await executePageCapability({ driver, capabilityId: 'page.select_option', input: {
      handle: 'new-task-input',
      option: 'Engineer',
      selected: false,
    } });
    expect(driver.selectOption).toHaveBeenCalledWith({ handle: 'new-task-input', option: 'Engineer' }, { selected: false });
    expect(result).toMatchObject({ selected: 'new-task-input', option: 'Engineer', optionSelected: false });
  });

  it('passes an explicit selected: true through the same as the default', async () => {
    await executePageCapability({ driver, capabilityId: 'page.select_option', input: {
      handle: 'new-task-input',
      option: 'Engineer',
      selected: true,
    } });
    expect(driver.selectOption).toHaveBeenCalledWith({ handle: 'new-task-input', option: 'Engineer' }, { selected: true });
  });

  it('rejects a non-boolean selected rather than coercing it', async () => {
    await expect(executePageCapability({ driver, capabilityId: 'page.select_option', input: {
      handle: 'new-task-input',
      option: 'Engineer',
      selected: 'yes',
    } })).rejects.toThrow(/"selected" must be a boolean/);
    expect(driver.selectOption).not.toHaveBeenCalled();
  });

  it('requires both the element and the option', async () => {
    await expect(executePageCapability({ driver, capabilityId: 'page.select_option', input: { handle: 'new-task-input' } }))
      .rejects.toThrow(/"option" is required/);
    await expect(executePageCapability({ driver, capabilityId: 'page.select_option', input: { option: 'Engineer' } }))
      .rejects.toThrow(/"handle" is required/);
    expect(driver.selectOption).not.toHaveBeenCalled();
  });

  it('refuses a handle that is not a published one, like every other element-addressed verb', async () => {
    await expect(executePageCapability({ driver, capabilityId: 'page.select_option', input: {
      handle: 'select[name=role]',
      option: 'Engineer',
    } })).rejects.toThrow(/published element handle/);
    expect(driver.selectOption).not.toHaveBeenCalled();
  });

  it('reports the target before and after, so a caller can confirm what got chosen', async () => {
    const { driver: observing } = createObservingDriver([
      { text: '', value: '', field: { type: 'select', name: 'role' }, options: ['Engineer', 'Designer'] },
      { text: '', value: 'engineer', field: { type: 'select', name: 'role' }, options: ['Engineer', 'Designer'] },
    ]);
    const result = await executePageCapability({ driver: observing, capabilityId: 'page.select_option', input: {
      handle: 'new-task-input',
      option: 'Engineer',
    } });
    expect(result).toMatchObject({
      selected: 'new-task-input',
      after: { value: 'engineer', options: ['Engineer', 'Designer'] },
      targetChanged: true,
    });
  });
});

describe('page.navigate', () => {
  const navigation = { id: 'notes', label: 'Notes', description: 'Notes', path: '/notes',
    routeTemplates: ['/notes'], allowedQueryParams: {}, entityTargets: [{ type: 'note', routeTemplate: '/notes' }] };

  it('reports unsupported selection when an entity-capable driver returns no navigation result', async () => {
    const legacy = createFakeDriver({
      listPages: vi.fn(async () => [{ id: 'notes', label: 'Notes', navigation }]),
    });
    const input = { page: 'notes', entity: { type: 'note', id: 'one' } };
    await expect(executePageCapability({ driver: legacy, capabilityId: 'page.navigate', input })).resolves.toEqual({
      navigatedTo: 'notes',
      before: { page: 'sunday-list', elementCount: 4 },
      after: { page: 'sunday-list', elementCount: 4 },
      selection: 'unsupported',
    });
    expect(legacy.navigate).toHaveBeenCalledExactlyOnceWith(input);
  });

  it('reveals an entity control and returns its state without activating it', async () => {
    const order: string[] = [];
    const entity = createFakeDriver({
      listPages: vi.fn(async () => [{ id: 'notes', label: 'Notes', navigation }]),
      navigate: vi.fn(async () => ({ path: '/notes', nextAction: { query: 'add-task', role: 'button' as const, intent: 'details' } })),
      settle: vi.fn(async () => { order.push('settle'); }),
      scrollTo: vi.fn(async () => { order.push('scroll'); }),
      describeState: vi.fn(async () => ({ text: 'Details', expanded: false, visible: true })),
    });
    await expect(executePageCapability({ driver: entity, capabilityId: 'page.navigate', input: { page: 'notes', entity: { type: 'note', id: 'one' } } }))
      .resolves.toMatchObject({ target: { handle: 'add-task-button', label: 'Submit the new task', state: { expanded: false, visible: true } } });
    expect(entity.findElements).toHaveBeenCalledWith({}, { query: 'add-task', role: 'button' });
    expect(entity.scrollTo).toHaveBeenCalledWith({ handle: 'add-task-button' });
    expect(order).toEqual(['settle', 'scroll']);
    expect(entity.click).not.toHaveBeenCalled();
  });

  it.each(['missing', 'ambiguous'])('leaves a %s entity control for discovery without guessing', async kind => {
    const entity = createFakeDriver({
      listPages: vi.fn(async () => [{ id: 'notes', label: 'Notes', navigation }]),
      navigate: vi.fn(async () => ({ path: '/notes', nextAction: { query: kind === 'missing' ? 'absent' : '', role: 'button' as const, intent: 'details' } })),
    });
    // Two distinct buttons satisfy the ambiguous discovery query.
    if (kind === 'ambiguous') entity.findElements = vi.fn(async () => [ELEMENTS[0]!, { ...ELEMENTS[0]!, handle: 'other-button' }]);
    const result = await executePageCapability({ driver: entity, capabilityId: 'page.navigate', input: { page: 'notes', entity: { type: 'note', id: 'one' } } });
    expect(result).not.toHaveProperty('target');
    expect(result).toHaveProperty('nextAction');
    expect(entity.scrollTo).not.toHaveBeenCalled();
    expect(entity.click).not.toHaveBeenCalled();
  });

  it('distinguishes the details disclosure from other buttons for the same entity', async () => {
    const entity = createFakeDriver({
      listPages: vi.fn(async () => [{ id: 'notes', label: 'Notes', navigation }]),
      navigate: vi.fn(async () => ({ path: '/notes', nextAction: { query: 'note', role: 'button' as const, intent: 'details' } })),
      findElements: vi.fn(async () => ['details', 'inspect', 'remove'].map(action => ({
        handle: `note-${action}`, role: 'button' as const, label: action, labelTruncated: false, page: 'notes',
      }))),
      describeState: vi.fn(async ({ handle }) => ({ text: handle, ...(handle === 'note-details' ? { expanded: false } : {}) })),
    });
    await expect(executePageCapability({ driver: entity, capabilityId: 'page.navigate', input: { page: 'notes', entity: { type: 'note', id: 'one' } } }))
      .resolves.toMatchObject({ target: { handle: 'note-details', state: { expanded: false } } });
    expect(entity.scrollTo).toHaveBeenCalledTimes(1);
    expect(entity.scrollTo).toHaveBeenCalledWith({ handle: 'note-details' });
    expect(entity.click).not.toHaveBeenCalled();
  });

  it('navigates to a published page, reporting what was showing before and after', async () => {
    expect(await executePageCapability({ driver, capabilityId: 'page.navigate', input: { page: 'notes' } }))
      .toEqual({
        navigatedTo: 'notes',
        before: { page: 'sunday-list', elementCount: 4 },
        after: { page: 'sunday-list', elementCount: 4 },
      });
    expect(driver.navigate).toHaveBeenCalledWith({ page: 'notes' });
  });

  it('refuses an unpublished page and names what is available, with each id\'s label', async () => {
    await expect(executePageCapability({ driver, capabilityId: 'page.navigate', input: { page: 'https://example.com' } }))
      .rejects.toThrow(
        /"https:\/\/example\.com" is not a published page\. Available: sunday-list \(Sunday List\), notes \(Notes\)/,
      );
    expect(driver.navigate).not.toHaveBeenCalled();
  });

  it('reports (none) when the host publishes no pages at all', async () => {
    const pageless = createFakeDriver({ listPages: vi.fn(async () => []) });
    await expect(executePageCapability({ driver: pageless, capabilityId: 'page.navigate', input: { page: 'anywhere' } }))
      .rejects.toThrow(/Available: \(none\)/);
  });

  it('bounds and strips the caller-supplied page before echoing it back in the refusal', async () => {
    // Regression: the raw `page` argument used to be interpolated straight into the thrown
    // message with no bound and no stripping — a bidi override (U+202E) plus a long run of
    // filler survived verbatim (5000+ chars observed). Every other piece of page-authored text
    // this system hands to a model goes through normalizeAgentLabel; this was the one path
    // that did not.
    const hostile = `‮${'x'.repeat(5000)}​evil-instruction`;
    let caught: Error | undefined;
    try {
      await executePageCapability({ driver, capabilityId: 'page.navigate', input: { page: hostile } });
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught!.message.length).toBeLessThan(400);
    expect(caught!.message).not.toMatch(/[\x00-\x1f‪-‮​-‏]/);
  });

  it('bounds and strips the pages it advertises as available — both id and label, not just the caller\'s argument', async () => {
    // `pages[].id` and `pages[].label` both come straight from the host's own `data-agent-page`
    // markup — page-authored text with no length bound, the same shape of risk as the caller's
    // `page` argument, in the exact same thrown message. Both fields carry a hostile payload here
    // so a fix that bounds only one of them still fails this test.
    const hostilePages = createFakeDriver({
      listPages: vi.fn(async () => [
        { id: `‮long-page-name-${'y'.repeat(500)}`, label: `‮long-page-label-${'z'.repeat(500)}` },
      ]),
    });
    let caught: Error | undefined;
    try {
      await executePageCapability({ driver: hostilePages, capabilityId: 'page.navigate', input: { page: 'nope' } });
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeInstanceOf(Error);
    // Two hostile fields bounded independently (id and label each capped at MAX_AGENT_LABEL_LENGTH,
    // 200), not one combined field — the message is bounded, just not as tightly as the
    // single-hostile-field case above, which is why this threshold is looser than that one's.
    expect(caught!.message.length).toBeLessThan(700);
    expect(caught!.message).not.toMatch(/[‪-‮]/);
  });

  it('reports an undefined page when the surface publishes no tagged elements to read one from', async () => {
    const bare = createFakeDriver({ findElements: vi.fn(async () => []) });
    expect(await executePageCapability({ driver: bare, capabilityId: 'page.navigate', input: { page: 'notes' } }))
      .toEqual({
        navigatedTo: 'notes',
        before: { page: undefined, elementCount: 0 },
        after: { page: undefined, elementCount: 0 },
      });
  });

  it('waits for the surface to settle before reading the destination', async () => {
    const order: string[] = [];
    const observing = createFakeDriver({
      navigate: vi.fn(async () => { order.push('navigate'); }),
      settle: vi.fn(async () => { order.push('settle'); }),
      findElements: vi.fn(async () => { order.push('read'); return ELEMENTS; }),
    });
    await executePageCapability({ driver: observing, capabilityId: 'page.navigate', input: { page: 'notes' } });
    // listPages/allowlist read happens first; what matters is read-navigate-settle-read.
    expect(order).toEqual(['read', 'navigate', 'settle', 'read']);
  });
});

/** State a driver reports for one handle, so the observation tests can vary it per call. */
function createObservingDriver(states: AgentElementRawState[]) {
  const queue = [...states];
  const describeState = vi.fn(async () => queue.shift() ?? null);
  return { driver: createFakeDriver({ describeState, settle: vi.fn(async () => undefined) }), describeState };
}

const UNCHECKED: AgentElementRawState = { text: 'Water the window plants', checked: false, visible: true };
const CHECKED: AgentElementRawState = { text: 'Water the window plants', checked: true, visible: true };

describe('write observation — the caller can check its own work', () => {
  it('reports the target before and after a click, and that it changed', async () => {
    const { driver: observing } = createObservingDriver([UNCHECKED, CHECKED]);
    expect(await executePageCapability({ driver: observing, capabilityId: 'page.click', input: { handle: 'task-water-plants' } }))
      .toEqual({
        clicked: 'task-water-plants',
        before: { text: 'Water the window plants', textTruncated: false, checked: false, visible: true },
        after: { text: 'Water the window plants', textTruncated: false, checked: true, visible: true },
        targetChanged: true,
      });
  });

  it('reports targetChanged false when the click left its own target exactly as it was', async () => {
    const { driver: observing } = createObservingDriver([UNCHECKED, UNCHECKED]);
    const result = await executePageCapability({ driver: observing, capabilityId: 'page.click', input: { handle: 'task-water-plants' } });
    expect(result).toMatchObject({ targetChanged: false });
  });

  it('reads state, acts, settles, then reads again — in that order', async () => {
    const order: string[] = [];
    const observing = createFakeDriver({
      describeState: vi.fn(async () => { order.push('read'); return UNCHECKED; }),
      click: vi.fn(async () => { order.push('click'); }),
      settle: vi.fn(async () => { order.push('settle'); }),
    });
    await executePageCapability({ driver: observing, capabilityId: 'page.click', input: { handle: 'task-water-plants' } });
    expect(order).toEqual(['read', 'click', 'settle', 'read']);
  });

  it('omits the after reading, and any verdict, when the click removed its own target', async () => {
    const { driver: observing } = createObservingDriver([UNCHECKED]);
    const result = await executePageCapability({ driver: observing, capabilityId: 'page.click', input: { handle: 'task-water-plants' } });
    expect(result).toEqual({
      clicked: 'task-water-plants',
      before: { text: 'Water the window plants', textTruncated: false, checked: false, visible: true },
    });
  });

  it('adds nothing at all for a driver that cannot observe itself', async () => {
    expect(await executePageCapability({ driver, capabilityId: 'page.click', input: { handle: 'task-water-plants' } }))
      .toEqual({ clicked: 'task-water-plants' });
  });

  it('reports what a filled field now holds', async () => {
    const { driver: observing } = createObservingDriver([
      { text: '', value: '', field: { type: 'text', name: 'task' } },
      { text: '', value: 'Ada Lovelace', field: { type: 'text', name: 'task' } },
    ]);
    const result = await executePageCapability({ driver: observing, capabilityId: 'page.fill', input: { handle: 'new-task-input', text: 'Ada Lovelace' } });
    expect(result).toMatchObject({
      filled: 'new-task-input',
      after: { value: 'Ada Lovelace', valueTruncated: false },
      targetChanged: true,
    });
  });

  it('still refuses a guarded field before observing anything', async () => {
    const { driver: observing, describeState } = createObservingDriver([UNCHECKED, UNCHECKED]);
    await expect(executePageCapability({ driver: observing, capabilityId: 'page.fill', input: { handle: 'account-password', text: 'hunter2' } }))
      .rejects.toThrow(/refusing to fill "account-password"/);
    expect(describeState).not.toHaveBeenCalled();
  });
});

describe('projectElementState — what a caller may see', () => {
  it('normalizes and bounds page-authored text', () => {
    expect(projectElementState({ raw: { text: '  Water   the‮ plants  ' } }))
      .toEqual({ text: 'Water the plants', textTruncated: false });
    expect(projectElementState({ raw: { text: 'x'.repeat(MAX_AGENT_LABEL_LENGTH + 10) } }).textTruncated).toBe(true);
  });

  it('reports the value of an ordinary field', () => {
    expect(projectElementState({ raw: { text: '', value: 'Ada', field: { type: 'text', name: 'full-name' } } }))
      .toMatchObject({ value: 'Ada', valueTruncated: false });
  });

  it('reports the value of a read-only field, which is not a secrecy question', () => {
    expect(projectElementState({ raw: { text: '', value: 'ACME Inc', field: { type: 'text', name: 'org', readOnly: true } } }))
      .toMatchObject({ value: 'ACME Inc' });
  });

  it('reports the value of a disabled field for the same reason', () => {
    expect(projectElementState({ raw: { text: '', value: 'ACME Inc', field: { type: 'text', name: 'org', disabled: true } } }))
      .toMatchObject({ value: 'ACME Inc' });
  });

  it.each([
    ['a password box', { type: 'password', name: 'password' }, 'this field type is never readable by an agent'],
    ['a hidden anti-forgery field', { type: 'hidden', name: 'csrf_token' }, 'this field type is never readable by an agent'],
    ['a card number', { type: 'text', autocomplete: 'cc-number', name: 'card' }, 'this field holds a credential or payment instrument'],
    ['a secret-looking name', { type: 'text', name: 'api_key' }, 'this field name indicates a secret or anti-forgery token'],
  ])('withholds the value of %s, and says so rather than reporting it empty', (_label, field, reason) => {
    const state = projectElementState({ raw: { text: '', value: 'super-secret', field } });
    expect(state.value).toBeUndefined();
    expect(state.valueWithheld).toBe(reason);
  });

  it('withholds a value that arrived with no attributes to check it against', () => {
    const state = projectElementState({ raw: { text: '', value: 'unknown provenance' } });
    expect(state.value).toBeUndefined();
    expect(state.valueWithheld).toMatch(/without the attributes needed to check it for secrets/);
  });

  it('reports a dropdown\'s options, bounded but never withheld', () => {
    // Which options exist is the page's own ontology — a caller needs it to pass a valid one to
    // page.select_option, and it reveals nothing about the user.
    const state = projectElementState({ raw: {
      text: '',
      value: 'secret',
      field: { type: 'select', name: 'auth_token' },
      options: ['  Engineer  ', 'Designer'],
    } });
    expect(state.options).toEqual(['Engineer', 'Designer']);
    // ...while the selected value of a secret-named dropdown is still withheld.
    expect(state.value).toBeUndefined();
    expect(state.valueWithheld).toBeDefined();
  });

  it('passes checked, disabled and visible through when the driver reported them', () => {
    expect(projectElementState({ raw: { text: 'Submit', checked: false, disabled: true, visible: false } }))
      .toEqual({ text: 'Submit', textTruncated: false, checked: false, disabled: true, visible: false });
  });

  it('withholds checked, not just value, on a refused checkbox/radio field', () => {
    // Regression: checked used to be spread into the result unconditionally, three lines above
    // the refusal check, so a checkbox whose name triggered the guard still reported its boolean
    // state even though `value` was withheld on the same descriptor.
    const state = projectElementState({ raw: {
      text: '',
      value: 'on',
      checked: true,
      field: { type: 'checkbox', name: 'otp_verified' },
    } });
    expect(state.checked).toBeUndefined();
    expect(state.valueWithheld).toBe('this field name indicates a secret or anti-forgery token');
  });

  it('withholds checked on a radio group named for a credential even though the option label is plain', () => {
    const state = projectElementState({ raw: {
      text: 'I am HIV positive',
      value: 'hiv-positive',
      checked: true,
      field: { type: 'radio', name: 'health_disclosure_password' },
    } });
    expect(state.checked).toBeUndefined();
    expect(state.valueWithheld).toBeDefined();
    // The option's own visible label is page ontology, not the user's data — unlike `checked`,
    // it must NOT be withheld. Blinding a caller to it would lose the "what is this option"
    // information for no reduction in what actually leaks (which option is chosen).
    expect(state.text).toBe('I am HIV positive');
  });

  it('still reports checked on an unrefused checkbox — the gate is the refusal, not the shape', () => {
    const state = projectElementState({ raw: {
      text: 'Water the plants',
      value: 'on',
      checked: true,
      field: { type: 'checkbox', name: 'task-water-plants' },
    } });
    expect(state.checked).toBe(true);
  });

  it('omits checked, disabled and visible rather than inventing false for them', () => {
    expect(projectElementState({ raw: { text: 'Heading' } })).toEqual({ text: 'Heading', textTruncated: false });
  });

  // Regression (2026-07-29 audit): `text` was reported unconditionally, which is right for every
  // element whose text is page-authored chrome (a checkbox's option label, a select's options)
  // and wrong for the one kind whose text IS the user's data — a contenteditable region. A
  // `<div contenteditable name="password">hunter2</div>` had its value withheld (it has no
  // `.value` to report in the first place) while handing the same secret straight back as `text`.
  describe('an editable region, whose text is its value rather than page chrome', () => {
    it('withholds the text of a refused editable region, and says why', () => {
      const state = projectElementState({ raw: {
        text: 'hunter2',
        textIsValue: true,
        field: { type: 'contenteditable', name: 'password' },
      } });
      expect(state.text).toBe('');
      expect(state.textTruncated).toBe(false);
      expect(state.textWithheld).toBe('this field name indicates a secret or anti-forgery token');
    });

    it('still reports the text of an editable region nothing about which is secret', () => {
      const state = projectElementState({ raw: {
        text: '  A short   bio  ',
        textIsValue: true,
        field: { type: 'contenteditable', name: 'bio' },
      } });
      expect(state.text).toBe('A short bio');
      expect(state.textWithheld).toBeUndefined();
    });

    it('withholds the text of an editable region that arrived with no descriptor to check', () => {
      // Same rule `value` already follows: content that cannot be checked is withheld rather
      // than trusted.
      const state = projectElementState({ raw: { text: 'hunter2', textIsValue: true } });
      expect(state.text).toBe('');
      expect(state.textWithheld)
        .toBe('this element reported contents without the attributes needed to check them for secrets');
    });

    it('leaves the text of every other element alone, refused or not', () => {
      // The checkbox case above proves the inverse: an option's own visible label stays readable
      // on a refused field. Only `textIsValue` changes that.
      const state = projectElementState({ raw: {
        text: 'I am HIV positive',
        value: 'on',
        field: { type: 'radio', name: 'health_disclosure_password' },
      } });
      expect(state.text).toBe('I am HIV positive');
      expect(state.textWithheld).toBeUndefined();
    });
  });
});

describe('page.find_elements — withState', () => {
  it('reports no state at all by default', async () => {
    const { driver: observing, describeState } = createObservingDriver([]);
    const result = await executePageCapability({ driver: observing, capabilityId: 'page.find_elements', input: {} }) as FindElementsResult;
    expect(result.elements.every((element) => element.state === undefined)).toBe(true);
    expect(describeState).not.toHaveBeenCalled();
  });

  it('attaches state to each element when asked', async () => {
    const observing = createFakeDriver({
      describeState: vi.fn(async ({ handle }: { handle: string }) => ({ text: `state of ${handle}`, visible: true })),
    });
    const result = await executePageCapability({ driver: observing, capabilityId: 'page.find_elements', input: { withState: true } }) as FindElementsResult;
    expect(result.elements[0]?.state).toEqual({
      text: 'state of add-task-button',
      textTruncated: false,
      visible: true,
    });
    expect(result.untrustedFields).toContain('elements[].state.value');
  });

  it('never reports a password field\'s contents, even in a bulk listing', async () => {
    const observing = createFakeDriver({
      describeState: vi.fn(async ({ handle }: { handle: string }) => ({
        text: '',
        value: 'hunter2',
        field: FIELDS[handle] ?? undefined,
      })),
    });
    const result = await executePageCapability({ driver: observing, capabilityId: 'page.find_elements', input: { withState: true } }) as FindElementsResult;
    const password = result.elements.find((element) => element.handle === 'account-password');
    expect(password?.state?.value).toBeUndefined();
    expect(password?.state?.valueWithheld).toBe('this field type is never readable by an agent');
  });

  it('says so plainly when the surface cannot observe itself', async () => {
    const result = await executePageCapability({ driver, capabilityId: 'page.find_elements', input: { withState: true } }) as FindElementsResult;
    expect(result.stateUnavailable).toBe(true);
    expect(result.elements.every((element) => element.state === undefined)).toBe(true);
    expect(result.untrustedFields).toEqual(['elements[].label', 'pages[].label']);
  });

  it('caps how many elements it will describe, and reports the cap rather than silently stopping', async () => {
    const many: AgentElementDescriptor[] = Array.from({ length: MAX_STATEFUL_ELEMENTS + 3 }, (_unused, index) => ({
      handle: `row-${index}`, role: 'status' as const, label: `Row ${index}`, labelTruncated: false, page: 'sunday-list',
    }));
    const observing = createFakeDriver({
      findElements: vi.fn(async () => many),
      describeState: vi.fn(async () => ({ text: 'row' })),
    });
    const result = await executePageCapability({ driver: observing, capabilityId: 'page.find_elements', input: { withState: true } }) as FindElementsResult;
    expect(result.stateTruncated).toBe(true);
    expect(result.elements[MAX_STATEFUL_ELEMENTS - 1]?.state).toBeDefined();
    expect(result.elements[MAX_STATEFUL_ELEMENTS]?.state).toBeUndefined();
    expect(observing.describeState).toHaveBeenCalledTimes(MAX_STATEFUL_ELEMENTS);
  });

  it('does not set stateTruncated when everything matched fits under the cap', async () => {
    const observing = createFakeDriver({ describeState: vi.fn(async () => ({ text: 'x' })) });
    const result = await executePageCapability({ driver: observing, capabilityId: 'page.find_elements', input: { withState: true } }) as FindElementsResult;
    expect(result.stateTruncated).toBeUndefined();
  });

  it('skips state for an element the page published under an unusable handle, rather than failing the listing', async () => {
    const observing = createFakeDriver({
      findElements: vi.fn(async () => [
        { handle: 'Not A Handle', role: undefined, label: 'Malformed', labelTruncated: false, page: 'sunday-list' },
      ]),
      describeState: vi.fn(async () => ({ text: 'never reached' })),
    });
    const result = await executePageCapability({ driver: observing, capabilityId: 'page.find_elements', input: { withState: true } }) as FindElementsResult;
    expect(result.elements[0]?.state).toBeUndefined();
    expect(observing.describeState).not.toHaveBeenCalled();
  });

  it('rejects a non-boolean withState through the shared schema check', async () => {
    await expect(executePageCapability({ driver, capabilityId: 'page.find_elements', input: { withState: 'yes' } }))
      .rejects.toThrow(/"withState" must be a boolean, received string/);
  });
});

it.each([
  { entity: { type: 'page', id: 'id' } },
  { query: { tab: 'installed' } },
])('an older driver cannot silently discard navigation state %j', async target => {
  const legacy = createFakeDriver();
  await expect(executePageCapability({ driver: legacy, capabilityId: 'page.navigate', input: { page: 'notes', ...target } }))
    .rejects.toThrow('does not publish entity or query navigation targets');
  expect(legacy.navigate).not.toHaveBeenCalled();
});

describe('executePageCapability — the cancellation signal is transparent to the driver', () => {
  // Bug class: the signal path wraps the driver in a decorator; a decorator that re-spells
  // `(args, options) => driver.x(args, options)` hands every driver an explicit `undefined`
  // options argument no caller passed. With and without a signal, every driver method must see
  // byte-for-byte the same calls.
  const VERBS: ReadonlyArray<{ capabilityId: string; input: Record<string, unknown> }> = [
    { capabilityId: 'page.find_elements', input: { query: 'task' } },
    { capabilityId: 'page.highlight', input: { handle: 'add-task-button' } },
    { capabilityId: 'page.scroll_to', input: { handle: 'add-task-button' } },
    { capabilityId: 'page.click', input: { handle: 'add-task-button' } },
    { capabilityId: 'page.fill', input: { handle: 'new-task-input', text: 'Water plants' } },
    { capabilityId: 'page.select_option', input: { handle: 'add-task-button', option: 'Notes' } },
    { capabilityId: 'page.navigate', input: { page: 'notes' } },
  ];
  const METHODS = ['findElements', 'listPages', 'describeField', 'highlight', 'scrollTo', 'click', 'fill', 'selectOption', 'navigate'] as const;

  async function callsFor(verb: (typeof VERBS)[number], signal?: AbortSignal) {
    const fake = createFakeDriver();
    await executePageCapability({ driver: fake, ...verb }, signal ? { signal } : {});
    return Object.fromEntries(METHODS.map(method => [method, vi.mocked(fake[method]).mock.calls]));
  }

  it.each(VERBS)('$capabilityId reaches the driver with the same arguments and arity', async verb => {
    const plain = await callsFor(verb);
    const signalled = await callsFor(verb, new AbortController().signal);
    expect(signalled).toStrictEqual(plain);
  });
});
