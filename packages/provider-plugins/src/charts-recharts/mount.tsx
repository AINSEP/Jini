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
import { cartesianChartProps, pieSlices, sharedChartProps } from './chart-props.js';
import { rechartsCellProblem, supportsRechartsSpec } from './descriptor.js';

export class UnsupportedChartSpecError extends Error {
  readonly code = 'UNSUPPORTED_CHART_SPEC';
  constructor(reason?: string) {
    super(reason ? `Unsupported Recharts chart specification. Refused: ${reason}.` : 'Unsupported Recharts chart specification.');
    this.name = 'UnsupportedChartSpecError';
  }
}

function assertSupported(spec: ChartRenderInput['spec']): void {
  if (!supportsRechartsSpec({ spec })) throw new UnsupportedChartSpecError(rechartsCellProblem({ spec }));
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
  if (spec.kind === 'pie') return <PieChart {...sharedChartProps(spec)} data={pieSlices(spec)} />;
  const cartesian = cartesianChartProps(spec);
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
  assertSupported(input.spec);
  let destroyed = false;
  let pending: { resolve: () => void; reject: (error: unknown) => void } | undefined;
  function reportError(error: unknown): void { pending?.reject(error); pending = undefined; options.onError?.(error); }
  const root = createRoot(element, { onUncaughtError: reportError, onCaughtError: () => {} });
  /** Each render settles its own acknowledgement; newer renders supersede pending commits. */
  function render(next: ChartRenderInput): Promise<void> {
    if (destroyed) return Promise.resolve();
    assertSupported(next.spec);
    applyTheme({ element, theme: next.theme });
    const previous = pending;
    let task!: NonNullable<typeof pending>;
    const acknowledgement = new Promise<void>((resolve, reject) => {
      task = { resolve, reject };
    });
    pending = task;
    // Schedule outside the executor so synchronous failures reach the mount cleanup.
    try {
      root.render(<ProviderBoundary onError={reportError} revision={task}>
        <ProviderChart {...next} onReady={() => { if (pending === task) pending = undefined; task.resolve(); }} />
      </ProviderBoundary>);
    } catch (error) {
      pending = previous;
      throw error;
    }
    previous?.resolve();
    return acknowledgement;
  }
  let ready: Promise<void>;
  try {
    ready = render(input);
  } catch (error) {
    root.unmount();
    throw error;
  }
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
