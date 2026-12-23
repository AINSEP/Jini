import { checkMethods } from '@jini-ai/core/provider-entry';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { tryRecordFailureReference, type ErrorReporter } from '@jini-ai/core/errors/reporter';

/** Framework-free mounting, failure recovery and table fallback. No React imports. */
import {
  type ChartInstance,
  type ChartProvider,
  chartPort, type ChartUpdate,
  type ChartSpec,
  type ChartTheme,
} from '@jini-ai/core/contracts/charts';
import { toChartModel } from './contract.js';
import { DEFAULT_CHART_THEME } from './default-theme.js';
import { selectChartProviders, type ChartProviderRegistry, type RegisteredChartProvider } from './registry.js';
import { applyChartTheme, renderChartTable } from './table.js';
export { applyChartTheme } from './table.js';

export interface MountChartOptions {
  readonly theme?: ChartTheme;
  readonly siteProvider?: string | undefined;
  readonly reporter?: Pick<ErrorReporter, 'record'> | undefined;
  readonly onProviderError?: (input: { provider: string; error: unknown }) => void;
  /** Told what is on screen: a provider drew, or only the data table did. May be told more than once
   * as data updates; never after `destroy`. */
  readonly onSettled?: (outcome: ChartDrawOutcome) => void;
}
export type ChartDrawOutcome =
  | { readonly renderStatus: 'drawn' }
  | { readonly renderStatus: 'table'; readonly reason: string };
export interface MountedChart extends ChartInstance {
  readonly ready: Promise<void>;
  update(input: { spec: ChartSpec; theme?: ChartTheme }, options?: Record<string, never>): Promise<void>;
}

/** Dynamic import is native; the host supplies an admitted immutable module URL and loads its CSS
 * at the rendering boundary. No manifest URL is itself a trust grant.
 */
export async function loadChartProvider(
  { url }: { url: string },
  { importModule = ({ url }: { url: string }) => import(/* @vite-ignore */ url) }: { importModule?: (input: { url: string }, options?: Record<string, never>) => Promise<unknown> } = {},
): Promise<ChartProvider<HTMLElement>> {
  const module = await importModule({ url });
  try {
    return checkMethods(module, chartPort) as ChartProvider<HTMLElement>;
  } catch (cause) {
    throw new TypeError(`Chart provider must export ${chartPort.methods.join(', ')}.`, { cause });
  }
}

/** Mount a vanilla provider into its own child node, keeping data visible until ready. Updates and
 * teardown invalidate pending loads so stale completions never attach to an unmounted host.
 * @example mountChart({ element, spec, registry }, { siteProvider: 'plugin.recharts' })
 */
export function mountChart(
  { element, spec, registry }: { element: HTMLElement; spec: ChartSpec; registry: ChartProviderRegistry },
  options: MountChartOptions = {},
): MountedChart {
  const model = toChartModel(spec);
  const fallback = element.ownerDocument.createElement('div'); fallback.dataset.chartFallback = '';
  const renderer = element.ownerDocument.createElement('div'); renderer.dataset.chartRenderer = '';
  element.append(fallback, renderer);
  const state: ChartMountState = {
    element, registry, options, fallback, renderer, failed: new Set<string>(),
    input: { spec: model, theme: options.theme ?? DEFAULT_CHART_THEME },
    active: undefined, pendingFailure: undefined, reference: undefined, generation: 0, revision: 0, destroyed: false,
  };
  const presentation = createChartPresentation(state);
  const { showData } = presentation;
  const attempt = createChartAttempt({ state, presentation });
  showData();
  const ready = attempt({ token: state.generation });
  return createMountedChart(state, { ...presentation, attempt }, ready);
}

type ActiveChart = { entry: RegisteredChartProvider; instance: ChartInstance };
interface ChartMountState {
  element: HTMLElement; registry: ChartProviderRegistry; options: MountChartOptions;
  fallback: HTMLElement; renderer: HTMLElement; failed: Set<string>;
  input: ChartUpdate; active: ActiveChart | undefined;
  pendingFailure: { error: unknown } | undefined;
  reference: string | undefined;
  generation: number; revision: number; destroyed: boolean;
}

function createChartPresentation(state: ChartMountState) {
  const { element, registry, options, fallback, renderer, failed } = state;

  /** Provider errors never prevent other providers or the data table from remaining usable. */
  function report({ entry, error }: { entry: RegisteredChartProvider; error: unknown }, { cleanup = false } = {}): void {
    if (!cleanup) state.pendingFailure = { error };
    // A host diagnostic failure must not strand a renderer or hide the data fallback.
    orFallbackSync({
      work: () => options.onProviderError?.({ provider: entry.id, error }),
      step: 'Notify chart error observer', fallback: undefined,
    });
    // Record cleanup even after recovery, without replacing a render incident on the data table.
    if (cleanup) tryRecordFailureReference({ error, step: 'Close chart provider', operation: 'chart.render' }, { reporter: options.reporter });
  }

  function dispose(): void {
    const previous = state.active; state.active = undefined;
    if (previous) {
      try { previous.instance.destroy({}); } catch (error) { report({ entry: previous.entry, error }, { cleanup: true }); }
    }
    renderer.replaceChildren(); fallback.hidden = false;
  }

  function showData(): void {
    applyChartTheme({ element, theme: state.input.theme }); renderChartTable({ element: fallback, spec: state.input.spec });
    fallback.hidden = false;
  }

  function candidates(): readonly RegisteredChartProvider[] {
    return selectChartProviders({ registry, spec: state.input.spec }, { siteProvider: options.siteProvider }).filter(({ id }) => !failed.has(id));
  }

  function isStaleMount({ token }: { token: number }, _options: Record<string, never> = {}): boolean {
    return state.destroyed || token !== state.generation;
  }

  function showFailure({ token }: { token: number }): void {
    if (isStaleMount({ token })) return;
    const reason = chartTableReason(state.pendingFailure);
    showChartFailure(state);
    state.options.onSettled?.({ renderStatus: 'table', reason });
  }

  function isCurrentUpdate(
    { current, updateRevision }: { current: ActiveChart; updateRevision: number },
    _options: Record<string, never> = {},
  ): boolean {
    return !state.destroyed && state.active === current && updateRevision === state.revision;
  }
  function isStaleRender({ token, renderRevision }: { token: number; renderRevision: number }): boolean {
    return isStaleMount({ token }) || renderRevision !== state.revision;
  }
  return { report, dispose, showData, showFailure, candidates, isStaleMount, isCurrentUpdate, isStaleRender };
}

/** Why the data table is all that shows. Capped: it travels to the model. */
function chartTableReason(failure: { error: unknown } | undefined): string {
  if (!failure) return 'No enabled chart provider can draw this chart (CHART_PROVIDER_UNAVAILABLE).';
  const detail = failure.error instanceof Error ? failure.error.message : String(failure.error);
  return `The chart provider failed: ${detail.slice(0, 300)} (CHART_RENDER_FAILED).`;
}

function showChartFailure(state: ChartMountState): void {
  // The data fallback can now show the incident reference when all providers fail.
  // Consume the failure here so later table updates keep the same reference.
  const { pendingFailure, fallback, options } = state;
  state.pendingFailure = undefined;
  if (pendingFailure) state.reference = tryRecordFailureReference({
    error: pendingFailure.error, step: 'Render chart', operation: 'chart.render',
  }, { reporter: options.reporter });
  const { reference } = state;
  if (!reference) return;
  const notice = fallback.ownerDocument.createElement('p');
  notice.setAttribute('role', 'status');
  notice.dataset.chartFailure = '';
  notice.textContent = `Chart rendering failed. The data is shown below. (error ${reference})`;
  fallback.querySelector('[data-chart-failure]')?.remove();
  fallback.prepend(notice);
}

/** The chart replaces the data table, and the host hears that it settled. */
function showDrawn({ state }: { state: ChartMountState }): void {
  state.fallback.hidden = true;
  state.options.onSettled?.({ renderStatus: 'drawn' });
}

function createChartAttempt({ state, presentation }: {
  state: ChartMountState;
  presentation: Pick<ReturnType<typeof createChartPresentation>, 'candidates' | 'isStaleMount' | 'isStaleRender' | 'report' | 'dispose' | 'showFailure'>;
}): (input: { token: number }) => Promise<void> {
  const { candidates, isStaleMount, isStaleRender, report, dispose, showFailure } = presentation;
  const { element, renderer, failed } = state;

  /** A provider can report during mount; defer until active is assigned and reject superseded work. */
  function renderError({ entry, error, token }: { entry: RegisteredChartProvider; error: unknown; token: number }): void {
    queueMicrotask(() => {
      if (isStaleMount({ token }) || state.active?.entry.id !== entry.id) return;
      failed.add(entry.id); report({ entry, error }); state.generation++; dispose();
      void attempt({ token: state.generation });
    });
  }
  async function attempt({ token }: { token: number }): Promise<void> {
    for (const entry of candidates()) {
      let renderRevision = state.revision;
      try {
        const provider = await entry.load({});
        if (isStaleMount({ token })) return;
        const frame = element.ownerDocument.createElement('div'); renderer.replaceChildren(frame);
        renderRevision = state.revision;
        const instance = provider.mount({ element: frame, applyTheme: applyChartTheme, ...state.input }, { onError: (error) => renderError({ entry, error, token }) });
        state.active = { entry, instance };
        await instance.ready;
        if (isStaleRender({ token, renderRevision })) return;
        state.pendingFailure = undefined; state.reference = undefined;
        showDrawn({ state }); return;
      } catch (error) {
        if (isStaleRender({ token, renderRevision })) return;
        failed.add(entry.id); report({ entry, error }); dispose();
      }
    }
    showFailure({ token });
  }
  return attempt;
}

function createMountedChart(state: ChartMountState, { showData, candidates, isCurrentUpdate, report, dispose, attempt }: Pick<ReturnType<typeof createChartPresentation>, 'showData' | 'candidates' | 'isCurrentUpdate' | 'report' | 'dispose'> & { attempt: ReturnType<typeof createChartAttempt> }, ready: Promise<void>): MountedChart {
  const { fallback, renderer, failed } = state;

  return {
    ready,
    async update({ spec: nextSpec, theme = state.input.theme }, _options = {}) {
      if (state.destroyed) return;
      const model = toChartModel(nextSpec);
      state.revision += 1;
      const updateRevision = state.revision;
      state.input = { spec: model, theme }; showData();
      const preferred = candidates()[0];
      if (state.active && preferred?.id === state.active.entry.id) {
        const current = state.active;
        try {
          await current.instance.update(state.input);
          if (isCurrentUpdate({ current, updateRevision })) showDrawn({ state });
          return;
        } catch (error) {
          if (!isCurrentUpdate({ current, updateRevision })) return;
          failed.add(current.entry.id); report({ entry: current.entry, error });
        }
      }
      state.generation++; dispose(); await attempt({ token: state.generation });
    },
    destroy(_input = {}, _options = {}) {
      if (state.destroyed) return;
      state.destroyed = true; state.generation++; dispose(); fallback.remove(); renderer.remove();
    },
  };
}
