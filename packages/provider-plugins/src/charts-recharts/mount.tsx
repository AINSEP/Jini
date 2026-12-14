/** Recharts owns one isolated React root inside the vanilla provider's assigned element. */
import { Component, useLayoutEffect, type ReactElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  ChartInstance,
  ChartMountOptions,
  ChartRenderInput,
  ChartThemeApplier,
} from '@jini-ai/core/contracts/charts';
import { BarChart } from './bar-chart.js';
import { LineChart } from './line-chart.js';
import { PieChart } from './pie-chart.js';
import { supportsRechartsSpec } from './descriptor.js';

export class UnsupportedChartSpecError extends Error {
  constructor() { super('Unsupported Recharts chart specification.'); this.name = 'UnsupportedChartSpecError'; }
}

/** Catch render/commit errors inside this provider's root and report through the vanilla ABI.
 * Core owns the data table and recovery chain; the provider must not invent another fallback.
 */
class ProviderBoundary extends Component<{ children: ReactNode; onError: (error: unknown) => void; revision: object }, { failed: boolean; revision: object }> {
  state = { failed: false, revision: this.props.revision };
  static getDerivedStateFromProps(props: { revision: object }, state: { revision: object }): { failed: boolean; revision: object } | null {
    return props.revision === state.revision ? null : { failed: false, revision: props.revision };
  }
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }
  componentDidCatch(error: Error): void { this.props.onError(error); }
  render(): ReactNode { return this.state.failed ? null : this.props.children; }
}

/** Commit acknowledgement lets the framework-free host retain its table until rendering succeeds. */
function ProviderChart({ spec, onReady }: ChartRenderInput & { onReady: () => void }): ReactElement {
  useLayoutEffect(onReady, [onReady]);
  const series = spec.series[0]!;
  const format = spec.axes?.y?.format ?? spec.format;
  const shared = { data: spec.data, categoryKey: spec.categoryKey!, valueKey: series.key,
    ...(series.color !== undefined ? { color: series.color } : {}), ...(series.label !== undefined ? { label: series.label } : {}),
    ...(spec.title !== undefined ? { title: spec.title } : {}), ...(spec.description !== undefined ? { description: spec.description } : {}),
    ...(format !== undefined ? { format } : {}),
  };
  if (spec.kind === 'pie') {
    const data = spec.data.map((row) => ({ name: String(row[spec.categoryKey!] ?? ''), value: row[series.key] as number }));
    return <PieChart {...shared} data={data} />;
  }
  const cartesian = { ...shared, series: spec.series,
    ...(spec.axes?.x?.label !== undefined ? { xAxisLabel: spec.axes.x.label } : {}),
    ...(spec.axes?.y?.label !== undefined ? { yAxisLabel: spec.axes.y.label } : {}),
  };
  return spec.kind === 'bar' ? <BarChart {...cartesian} /> : <LineChart {...cartesian} />;
}

/** Mount/update/destroy implements the UI vanilla ABI; no host React instance is shared.
 * @throws {UnsupportedChartSpecError} The artifact cannot render the supplied spec (see `supportsRechartsSpec`).
 * @example mount({ element, spec, theme, applyTheme }, { onError: reportProviderFailure })
 */
export function mount(
  { element, applyTheme, ...input }: ChartRenderInput & { element: HTMLElement; applyTheme: ChartThemeApplier<HTMLElement> },
  options: ChartMountOptions = {},
): ChartInstance {
  if (!supportsRechartsSpec({ spec: input.spec })) throw new UnsupportedChartSpecError();
  let destroyed = false;
  let pending: { resolve: () => void; reject: (error: unknown) => void } | undefined;
  function reportError(error: unknown): void { pending?.reject(error); pending = undefined; options.onError?.(error); }
  const root = createRoot(element, { onUncaughtError: reportError, onCaughtError: () => {} });
  /** Each render settles its own acknowledgement; newer renders supersede pending commits. */
  function render(next: ChartRenderInput): Promise<void> {
    if (destroyed) return Promise.resolve();
    if (!supportsRechartsSpec({ spec: next.spec })) throw new UnsupportedChartSpecError();
    pending?.resolve(); applyTheme({ element, theme: next.theme });
    return new Promise((resolve, reject) => {
      const task = { resolve, reject }; pending = task;
      root.render(<ProviderBoundary onError={reportError} revision={task}>
        <ProviderChart {...next} onReady={() => { if (pending === task) pending = undefined; resolve(); }} />
      </ProviderBoundary>);
    });
  }
  const ready = render(input);
  return {
    ready,
    update(next, _options = {}) { return render(next); },
    destroy(_input = {}, _options = {}) {
      if (destroyed) return;
      destroyed = true; pending?.resolve(); pending = undefined;
      // unmount() removes React's own nodes. Clearing them here as well races React when the host
      // destroys from inside its own commit (unmount is deferred) and throws NotFoundError.
      root.unmount();
    },
  };
}
