import { describe, expect, it, vi } from 'vitest';
import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';
import {
  createCanvasHtmlPort, createDesignCanvas, type CanvasHtmlPort, type CanvasLintPort, type CanvasLintReport,
  type CanvasSnapshot, type DesignCanvasDependencies,
} from '../index.js';
import { createMemoryCanvasStore } from '../test-support/memory-store.js';

const startHtml = [
  '<h1 data-agent-element="title" style="color:#ff0000;padding:8px;gap:2px">Welcome</h1>',
  '<img data-agent-element="hero">',
  '<img data-agent-element="decor" alt="">',
  '<button data-agent-element="save">Save</button>',
  '<button data-agent-element="empty"></button>',
  '<a data-agent-element="home" href="/"><span>Home</span></a>',
  '<button data-agent-element="twice">A</button>',
  '<button data-agent-element="twice">B</button>',
  '<div data-agent-element="bad handle">x</div>',
  '<div data-agent-element="var" style="padding:var(--space)">x</div>',
  '<div data-agent-element="loose" style="padding:3px">x</div>',
  '<div data-agent-element="junk" style=";; padding: ; color:9px">x</div>',
  '<button data-agent-element="labelled" aria-label="Close"></button>',
  '<button data-agent-element="by-id" aria-labelledby="rule"></button>',
  '<button data-agent-element="titled" title="Help"></button>',
  '<input data-agent-element="field" value="Name">',
  '<input data-agent-element="image" type="image" alt="Go">',
  '<img data-agent-element="pic" role="button" alt="Chart">',
  '<img data-agent-element="pic2" role="button" alt="">',
  '<input data-agent-element="bare">',
  '<button data-agent-element="icon"><img alt="Search"></button>',
  '<button data-agent-element="icon2"><img alt=\'Go\'></button>',
  '<button data-agent-element="entity">&amp; &#x41; &bogus; &#0; &#x110000;</button>',
  '<div data-agent-element="tab" role="tab"></div>',
  '<div data-agent-element="tab2" role="tab">Tab</div>',
  '<div data-agent-element="landmark" role="region"></div>',
  '<a data-agent-element="plain">Link</a>',
  '<input data-agent-element="secret" type="hidden">',
  '<button data-agent-element="hidden" aria-hidden="true">x</button>',
  '<button data-agent-element="gone" hidden>x</button>',
].join('\n');

function seedBoard(): CanvasSnapshot {
  return {
    id: 'demo', revision: 0, startScreenId: 'start',
    screens: [
      { id: 'start', html: startHtml, viewportWidth: 800, width: 800, height: 600, x: 0, y: 0 },
      { id: 'detail', html: '<p data-agent-element="copy">Detail</p>', viewportWidth: 800, width: 800, height: 600, x: 850, y: 0 },
    ],
    hotspots: [
      { id: 'ok', screenId: 'start', handle: 'title', action: 'navigate', targetId: 'detail' },
      { id: 'lost-source', screenId: 'gone', handle: 'title', action: 'back' },
      { id: 'lost-target', screenId: 'start', handle: 'title', action: 'overlay', targetId: 'gone' },
      { id: 'no-target', screenId: 'start', handle: 'title', action: 'navigate' },
      { id: 'back-ok', screenId: 'start', handle: 'title', action: 'back' },
    ],
    components: [], instances: [], items: [], drawing: [],
    tokens: [
      { name: '--brand', type: 'color', value: '#FF0000' },
      { name: '--space', type: 'length', value: '8px' },
      { name: '--gap', type: 'length', value: '2px' },
    ],
  };
}

function lintFixture({ lint, html, board }: { lint?: CanvasLintPort; html?: CanvasHtmlPort; board?: CanvasSnapshot } = {}) {
  const seed = board ?? seedBoard();
  const store = createMemoryCanvasStore({ boards: [seed] });
  const principal = { id: 'owner', kind: 'user', roles: [] } as const;
  const dependencies: DesignCanvasDependencies = {
    store,
    policy: { authorize: () => 'allow' as const },
    html: html ?? createCanvasHtmlPort({ scan: scanHtmlRegions }),
    ...(lint === undefined ? {} : { lint }),
  };
  const canvas = createDesignCanvas(dependencies);
  const invoke = async (commandId: string, input: Record<string, unknown>, options: { signal?: AbortSignal; target?: typeof canvas } = {}): Promise<unknown> => {
    const registration = (options.target ?? canvas).registrations.find(({ descriptor }) => descriptor.id === commandId);
    if (!registration) throw new Error(`Missing ${commandId} command`);
    return registration.handler({
      principal, run: { id: 'turn' }, executionId: 'execution',
      signal: options.signal ?? new AbortController().signal,
      input: { boardId: 'demo', ...input },
    });
  };
  const call = async (input: Record<string, unknown>, options: { signal?: AbortSignal; target?: typeof canvas } = {}): Promise<CanvasLintReport> =>
    invoke('design.screen.lint', input, options) as Promise<CanvasLintReport>;
  return { seed, store, principal, dependencies, canvas, invoke, call };
}

describe('design.screen.lint', () => {
  it('is a read-only command that accepts only a board and an optional screen', async () => {
    const { canvas, call } = lintFixture();
    const registration = canvas.registrations.find(({ descriptor }) => descriptor.id === 'design.screen.lint');
    expect(registration?.descriptor).toMatchObject({ readOnly: true, sideEffects: 'none' });
    await expect(call({ expectedRevision: 0 })).rejects.toThrow('Unexpected field');
    await expect(call({ screenId: 'missing' })).rejects.toThrow('not on the current board');
  });

  it('reports handle, alt, accessible-name, token-drift and hotspot findings pinned to the revision', async () => {
    const report = await lintFixture().call({});
    expect(report.revision).toBe(0);
    const byRule = (rule: string) => report.findings.filter(finding => finding.rule === rule);
    expect(byRule('image-alt').map(finding => finding.handle)).toEqual(['hero']);
    expect(byRule('interactive-name').map(finding => finding.handle).sort()).toEqual(['bare', 'empty', 'pic2', 'tab']);
    expect(byRule('duplicate-handle')).toMatchObject([{ handle: 'twice', severity: 'error', details: { count: 2 } }]);
    expect(byRule('unstable-handle').map(finding => finding.handle)).toEqual(['bad handle']);
    expect(byRule('dangling-hotspot').map(finding => finding.hotspotId)).toEqual(['lost-source', 'lost-target', 'no-target']);
    const drift = byRule('token-drift');
    expect(drift.map(finding => finding.details?.property).sort()).toEqual(['color', 'gap', 'padding']);
    expect(drift.find(finding => finding.details?.property === 'padding')?.fix).toEqual({ style: { padding: 'var(--space)' } });
    expect(drift.find(finding => finding.details?.property === 'color')?.fix).toBeUndefined();
    expect(report.findings.some(finding => finding.handle === 'labelled' || finding.handle === 'entity')).toBe(false);
  });

  it('suggests a token fix that patchElement accepts unchanged', async () => {
    const board: CanvasSnapshot = {
      ...seedBoard(), hotspots: [],
      screens: [{ id: 'start', html: '<h1 data-agent-element="title" style="padding:8px">Welcome</h1>', viewportWidth: 800, width: 800, height: 600, x: 0, y: 0 }],
    };
    const { invoke, call } = lintFixture({ board });
    const report = await call({ screenId: 'start' });
    const fix = report.findings.find(finding => finding.rule === 'token-drift' && finding.details?.property === 'padding')?.fix;
    expect(fix).toEqual({ style: { padding: 'var(--space)' } });
    await expect(invoke('design.screen.patchElement', {
      screenId: 'start', handle: 'title', style: fix?.style, expectedRevision: 0,
    })).resolves.toBeDefined();
  });

  it('scopes screens and hotspots when a screen is selected', async () => {
    const report = await lintFixture().call({ screenId: 'detail' });
    expect(report).toEqual({ revision: 0, findings: [] });
  });

  it('adds contrast and axe findings only through the injected lint port', async () => {
    const contrast = vi.fn(({ handle }: { handle: string }) => {
      if (handle === 'title') return { ratio: 3 };
      if (handle === 'save') return { ratio: 3.5, largeText: true };
      if (handle === 'home') return { ratio: 3.5 };
      return undefined;
    });
    const audit = vi.fn(async () => [
      { id: 'color-contrast', impact: 'serious' as const, message: 'Elements must meet minimum color contrast', handle: 'save', helpUrl: 'https://deque.example/color-contrast' },
      { id: 'region', impact: 'moderate' as const, message: 'All page content should be in landmarks' },
      { id: 'label', impact: 'critical' as const, message: 'Critical control' },
      { id: 'mystery', message: 'No impact reported' },
    ]);
    const report = await lintFixture({ lint: { contrast, audit } }).call({ screenId: 'start' });
    const measured = new Set(contrast.mock.calls.map(([input]) => input.handle));
    expect(measured.has('title')).toBe(true);
    expect(measured.has('twice')).toBe(false);
    expect(measured.has('empty')).toBe(false);
    expect(report.findings.filter(finding => finding.rule === 'contrast')).toMatchObject([
      { handle: 'title', severity: 'error', details: { ratio: 3, required: 4.5 } },
      { handle: 'home', severity: 'error', details: { ratio: 3.5, required: 4.5 } },
    ]);
    expect(report.findings.filter(finding => finding.rule === 'a11y')).toMatchObject([
      { handle: 'save', severity: 'error', details: { rule: 'color-contrast', impact: 'serious' } },
      { severity: 'warning', details: { rule: 'region', impact: 'moderate' } },
      { severity: 'error', details: { rule: 'label', impact: 'critical' } },
      { severity: 'warning', details: { rule: 'mystery', impact: 'unknown' } },
    ]);
  });

  it('rejects findings when the board advances while a port is measuring', async () => {
    const { seed, store, principal, call } = lintFixture({
      lint: {
        contrast: async () => {
          await store.commit({ boardId: 'demo', principal, run: { id: 'other' }, expectedRevision: 0, next: { ...seed, revision: 1 } });
          return { ratio: 21 };
        },
      },
    });
    await expect(call({})).rejects.toThrow('changed');
  });

  it('refuses an impossible contrast ratio instead of reporting a bogus pass', async () => {
    const { call } = lintFixture({ lint: { contrast: () => ({ ratio: 42 }) } });
    await expect(call({})).rejects.toThrow('canvas.lint.contrast-result');
  });

  it('keeps the port failure and its cause while naming the failing screen and handle', async () => {
    const { call } = lintFixture({ lint: { contrast: () => { throw new Error('frame exploded'); } } });
    await expect(call({})).rejects.toThrow(/frame exploded.*canvas\.lint\.port/su);
    await expect(call({})).rejects.toMatchObject({ name: 'ToolInputError', cause: expect.objectContaining({ message: 'frame exploded' }) });
  });

  it('rethrows the original error when the caller already cancelled', async () => {
    const controller = new AbortController();
    const { call } = lintFixture({
      lint: { contrast: () => { controller.abort(); throw new Error('discarded'); } },
    });
    await expect(call({}, { signal: controller.signal })).rejects.toThrow('discarded');
  });

  it('refuses a non-list audit result', async () => {
    const { call } = lintFixture({ lint: { audit: () => null as unknown as readonly never[] } });
    await expect(call({})).rejects.toThrow('canvas.lint.audit-result');
  });

  it('inspects unsafe and clipped ranges without pretending they are patchable', async () => {
    const html: CanvasHtmlPort = {
      elements: () => [
        { handle: 'ghost', start: -1, openEnd: -1, tag: 'button', innerEnd: 12 },
        { handle: 'no-end', start: 0, openEnd: 5, tag: 'button' },
        { handle: 'clipped', start: 0, openEnd: 10, innerEnd: 5, tag: 'button' },
        { handle: 'untagged', start: 0, openEnd: 5 },
      ],
    };
    const report = await lintFixture({ html }).call({ screenId: 'start' });
    expect(report.findings.filter(finding => finding.rule === 'unstable-handle')).toMatchObject([{ handle: 'ghost' }]);
    expect(report.findings.filter(finding => finding.rule === 'interactive-name').map(finding => finding.handle)).toEqual(['ghost', 'no-end', 'clipped']);
  });
});
