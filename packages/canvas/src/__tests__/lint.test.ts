import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';
import { describe, expect, it, vi } from 'vitest';
import { createSourceAnalysis } from '../adapters/parse5/index.js';
import { createCanvasHtmlPort, createDesignCanvas, type CanvasHotspot, type CanvasLintPort, type CanvasScreenLint, type DesignCommandInput } from '../index.js';
import { createMemoryCanvasStore } from '../test-support/memory-store.js';
import { designFixture } from './design-fixture.js';

const toolId = 'design.screen.lint';

function fixture(html: string, { scanOnly = false, deny = false, hotspots = [], lint }: {
  scanOnly?: boolean; deny?: boolean; hotspots?: readonly CanvasHotspot[]; lint?: CanvasLintPort;
} = {}) {
  const { seed, dependencies } = designFixture();
  const board = { ...seed, revision: 7, screens: [{ ...seed.screens[0]!, html }, seed.screens[1]!], hotspots,
    tokens: [{ name: '--space', type: 'length', value: '8px' }] as const };
  const store = createMemoryCanvasStore({ boards: [board] });
  const commit = vi.spyOn(store, 'commit');
  const port = createCanvasHtmlPort({ scan: scanHtmlRegions, ...(scanOnly ? {} : { analyze: createSourceAnalysis() }) });
  const canvas = createDesignCanvas({ store, html: port, ...(lint ? { lint } : {}), policy: { authorize: () => deny ? 'deny' : 'allow' } });
  const registry = createToolRegistry({});
  canvas.register({ registry });
  const executor = createToolExecutor({ registry });
  const input: DesignCommandInput<typeof toolId> = { boardId: 'demo' };
  const execute = (overrides: Record<string, unknown> = {}) => executor.execute({
    toolId, principal: dependencies.principal, run: { id: 'lint' }, input: { ...input, ...overrides },
  });
  const registration = canvas.registrations.find(row => row.descriptor.id === toolId)!;
  const invoke = (overrides: Record<string, unknown> = {}) => registration.handler({
    principal: dependencies.principal, run: { id: 'lint' }, executionId: 'lint',
    signal: new AbortController().signal, input: { ...input, ...overrides },
  });
  return { board, store, commit, execute, invoke, descriptor: registration.descriptor };
}

describe('design.screen.lint', () => {
  it('reports exact findings in source order and leaves the snapshot and history intact', async () => {
    const html = [
      '<div data-agent-element="same"></div><div data-agent-element="same"></div>',
      '<img><img alt="">',
      '<label for="email">Email</label><input id="email">',
      '<button data-agent-element="open" aria-labelledby="missing"><span hidden>Hidden name</span></button>',
      '<input aria-labelledby="hint"><span id="hint" hidden>Explicitly referenced label</span>',
      '<input value="This is not a label">',
      '<div hidden><img><button></button></div><!-- <img> -->',
      '<button style="display: none !important; display: block"></button>',
      '<div data-agent-element="card" style="padding: 8px"></div>',
    ].join('');
    const { board, store, commit, execute, descriptor } = fixture(html, { hotspots: [
      { id: 'broken-target', screenId: 'start', handle: 'open', action: 'navigate', targetId: 'removed' },
      { id: 'broken-handle', screenId: 'start', handle: 'removed', action: 'back' },
      { id: 'valid-back', screenId: 'start', handle: 'open', action: 'back' },
      { id: 'broken-source', screenId: 'removed', handle: 'open', action: 'back' },
    ] });
    expect(descriptor).toMatchObject({ readOnly: true, sideEffects: 'none',
      inputSchema: { additionalProperties: false, required: ['boardId'], properties: {
        screenId: { type: 'string', minLength: 1, maxLength: 300 },
      } } });
    const result = await execute();
    expect(result.status).toBe('completed');
    expect(result.output).toEqual({
      revision: 7, truncated: false,
      coverage: ['start', 'detail'].map(screenId => ({ screenId, source: 'full', contrast: false, audit: false })),
      findings: [
        { code: 'canvas.lint.duplicate-handle', severity: 'error', handle: 'same', message: 'Handle "same" occurs more than once. Give each element a unique handle.' },
        { code: 'canvas.lint.missing-alt', severity: 'warning', message: 'Image is missing alt. Add a description or alt="" for decoration.' },
        { code: 'canvas.lint.dangling-hotspot', severity: 'error', hotspotId: 'broken-target', message: 'Hotspot "broken-target" has a broken reference: target screen "removed" is missing. Repair or remove the hotspot.' },
        { code: 'canvas.lint.missing-name', severity: 'warning', handle: 'open', message: 'button is missing an accessible name. Add visible label text or a valid ARIA label.' },
        { code: 'canvas.lint.missing-name', severity: 'warning', message: 'input is missing an accessible name. Add visible label text or a valid ARIA label.' },
        { code: 'canvas.lint.token-drift', severity: 'warning', handle: 'card', message: 'padding uses 8px. Consider var(--space).' },
        { code: 'canvas.lint.dangling-hotspot', severity: 'error', hotspotId: 'broken-handle', message: 'Hotspot "broken-handle" has a broken reference: source handle "removed" is missing or ambiguous. Repair or remove the hotspot.' },
        { code: 'canvas.lint.dangling-hotspot', severity: 'error', hotspotId: 'broken-source', screenId: 'removed', message: 'Hotspot "broken-source" has a broken reference: source screen "removed" is missing. Repair or remove the hotspot.' },
      ].map(finding => ({ screenId: 'start', ...finding })),
    });
    expect(await store.read({ boardId: board.id })).toEqual(board);
    expect(commit).not.toHaveBeenCalled();
    expect(await store.checkpoints({ boardId: board.id })).toEqual([]);
  });

  it('discloses scan-only coverage and sets truncation at the 501st finding', async () => {
    const coverage = [{ screenId: 'start', source: 'handled', contrast: false, audit: false }];
    const { execute } = fixture('<img>', { scanOnly: true });
    expect(await execute({ screenId: 'start' })).toMatchObject({
      status: 'completed', output: { revision: 7, findings: [], truncated: false, coverage },
    });
    for (const count of [500, 501]) {
      const { execute } = fixture('<img>'.repeat(count));
      const response = await execute({ screenId: 'start' });
      expect(response.status).toBe('completed');
      const result = response.output as CanvasScreenLint;
      expect(result.truncated).toBe(count === 501);
      expect(result.findings).toHaveLength(500);
      expect(result.findings.every(row => row.code === 'canvas.lint.missing-alt')).toBe(true);
    }
  });

  it('rejects invalid ratios and compares unrounded ordinary and large text thresholds', async () => {
    let ratio = 0;
    const check = vi.fn<CanvasLintPort['check']>(async () => ({ contrast: true, samples: [
      { handle: 'large', ratio: 3, largeText: true },
      { handle: 'fail', ratio, largeText: false },
      { handle: 'pass', ratio: 4.5, largeText: false },
    ] }));
    const html = ['fail', 'pass', 'large'].map(handle => `<p data-agent-element="${handle}">Text</p>`).join('');
    const { board, commit, execute } = fixture(html, { lint: { check } });
    await expect(execute({ screenId: 'start' })).resolves.toMatchObject({
      status: 'failed', error: 'lint returned invalid contrast ratio (expected 1–21). Details: canvas.port.invalid',
    });
    ratio = 4.499;
    const result = await execute({ screenId: 'start' });
    expect(result.status).toBe('completed');
    expect(result.output).toEqual({ revision: 7, truncated: false,
      coverage: [{ screenId: 'start', source: 'full', contrast: true, audit: false }],
      findings: [{ screenId: 'start', handle: 'fail', code: 'canvas.lint.contrast', severity: 'error',
        message: 'Text contrast is 4.499:1. Adjust the foreground or background to reach 4.5:1.' }],
    });
    expect(check).toHaveBeenLastCalledWith({ board, principal: expect.objectContaining({ id: expect.any(String) }), screenId: 'start' },
      { signal: expect.any(AbortSignal) });
    expect(commit).not.toHaveBeenCalled();
  });

  it('reports each audited node and rejects forged, oversized or stale results', async () => {
    const audit = [{ rule: 'button-name', handle: 'first' }, { rule: 'button-name', handle: 'second' }];
    const check = vi.fn<CanvasLintPort['check']>(async () => ({ contrast: false, samples: [], audit }));
    const { board, store, commit, invoke } = fixture(
      '<button data-agent-element="first"></button><button data-agent-element="second"></button>', { lint: { check } },
    );
    const result = await invoke({ screenId: 'start' }) as CanvasScreenLint;
    expect(result.coverage).toEqual([{ screenId: 'start', source: 'full', contrast: false, audit: true }]);
    expect(result.findings.filter(row => row.code === 'canvas.lint.audit.button-name')).toEqual(audit.map(({ handle }) => ({
      screenId: 'start', handle, severity: 'error', code: 'canvas.lint.audit.button-name',
      message: 'Accessibility rule "button-name" failed. Review the rule guidance and correct the affected markup.',
    })));
    check.mockResolvedValueOnce({ contrast: false, samples: [], audit: [{ rule: 'button-name', handle: 'forged' }] });
    await expect(invoke({ screenId: 'start' })).rejects.toMatchObject({
      code: 'canvas.port.invalid', message: 'lint returned invalid audit violation handle. Details: canvas.port.invalid',
    });
    check.mockResolvedValueOnce({ contrast: false, samples: [], audit: Array.from({ length: 501 }, () => audit[0]!) });
    await expect(invoke({ screenId: 'start' })).rejects.toMatchObject({
      code: 'canvas.port.invalid', message: 'lint returned invalid audit violations (expected at most 500). Details: canvas.port.invalid',
    });
    let finish!: (result: Awaited<ReturnType<CanvasLintPort['check']>>) => void;
    check.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = invoke({ screenId: 'start' });
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    vi.spyOn(store, 'read').mockResolvedValue({ ...board, revision: board.revision + 1 });
    finish({ contrast: false, samples: [], audit });
    await expect(pending).rejects.toMatchObject({ code: 'canvas.revision.stale' });
    expect(commit).not.toHaveBeenCalled();
  });

  it('enforces host policy and closed input validation', async () => {
    const { execute, invoke } = fixture('');
    expect((await fixture('', { deny: true }).execute()).status).toBe('denied');
    expect(await execute({ extra: true })).toMatchObject({ status: 'failed', errorKind: 'validation' });
    await expect(invoke({ extra: true })).rejects.toMatchObject({ code: 'canvas.input.field', message: expect.stringContaining('extra must be a declared field') });
    for (const screenId of [0, 's'.repeat(301)]) {
      expect(await execute({ screenId })).toMatchObject({ status: 'failed', error: expect.stringMatching(/screenId.*Details: canvas\.input\.field/u) });
    }
    expect(await execute({ screenId: 's'.repeat(300) })).toMatchObject({
      status: 'failed', error: expect.stringMatching(/is absent from this board\. Details: canvas\.screen\.missing/u),
    });
  });
});
