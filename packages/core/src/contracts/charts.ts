/** Element type belongs to the host so the contract needs no DOM library. */
import type { DomainModel } from './model.js';
import type { ResourceHandle, ResourceMountOptions, ResourcePort } from '../provider-entry.js';
export { resourceMethods as chartMethods, resourcePort as chartPort } from '../provider-entry.js';

export type ChartKind = 'bar' | 'line' | 'pie' | (string & {});
export type ChartValue = string | number | boolean | null | ChartValue[] | { [key: string]: ChartValue };

interface ChartFormat {
  /** Percent displays fractional values such as 0.0312 as 3.12%. */
  style?: 'percent' | undefined;
  locale?: string | undefined;
  notation?: 'standard' | 'compact' | undefined;
  /** Most fraction digits a chart label shows (0 to 20). The data table keeps exact values. */
  precision?: number | undefined;
}
interface ChartAxis { label?: string | undefined; format?: ChartFormat | undefined }

/** Serializable, provider-neutral specification; kind admission belongs to each provider. */
export interface ChartSpec {
  readonly kind: ChartKind;
  data: Record<string, ChartValue>[];
  categoryKey?: string | undefined;
  series: { key: string; label?: string | undefined; color?: string | undefined }[];
  title?: string | undefined;
  description?: string | undefined;
  axes?: { x?: ChartAxis | undefined; y?: ChartAxis | undefined } | undefined;
  format?: ChartFormat | undefined;
  /** Optional totals row for the data-table view, keyed like `data` rows. Chart providers may ignore it. */
  totals?: Record<string, ChartValue> | undefined;
  provider?: string | undefined;
}

/** The provider model. Existing saved ChartSpec inputs are version 1. */
export interface ChartModel extends DomainModel, ChartSpec {
  readonly schemaVersion: 1;
}

/** CSS token names are common across providers; no library props cross this boundary. */
export interface ChartTheme {
  readonly mode: 'light' | 'dark' | 'auto';
  readonly tokens?: Readonly<Record<string, string>>;
}
export interface ChartRenderInput { readonly spec: ChartSpec; readonly theme: ChartTheme }
/** The shared resource mount options. Its onError reports errors occurring after mount returns (for example a React commit failure). */
export type ChartMountOptions = Partial<ResourceMountOptions>;
export interface ChartInstance extends ResourceHandle<ChartRenderInput> {
  /** Hosts retain the fallback until an asynchronous first render completes. */
  readonly ready?: Promise<void>;
  update(input: ChartRenderInput, options?: Record<string, never>): void | Promise<void>;
  destroy(input?: Record<string, never>, options?: Record<string, never>): void;
}
/** Applies the theme's tokens to the element a provider draws into; the host supplies it at mount. */
export type ChartThemeApplier<E = unknown> = (input: { element: E; theme: ChartTheme }, options?: Record<string, never>) => void;
export interface ChartUpdate extends ChartRenderInput { readonly spec: ChartModel }
export interface ChartMountInput<E> extends ChartUpdate {
  readonly element: E;
  readonly applyTheme: ChartThemeApplier<E>;
}
export interface ChartProvider<E = unknown> extends ResourcePort<ChartMountInput<E>, ChartUpdate> {
  mount(input: ChartMountInput<E>, options: ResourceMountOptions): ChartInstance;
}

/** Legacy host registration, adapted to a lazy provider entry by the UI registry. */
export interface ChartProviderEntry<E = unknown> {
  readonly label?: string;
  readonly default?: boolean;
  readonly id: string;
  readonly kinds: readonly ChartKind[];
  readonly enabled: boolean;
  /** Optional stricter admission, e.g. rejecting multi-series specs until implemented. */
  readonly supports?: (input: { readonly spec: ChartSpec }, options?: Record<string, never>) => boolean;
  load(input: Record<string, never>, options?: Record<string, never>): Promise<ChartProvider<E>>;
}
