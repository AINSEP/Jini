export interface CanvasPosition {
  readonly x: number;
  readonly y: number;
  readonly scale?: number;
}

interface CanvasGridAppearance {
  readonly id: string;
  readonly color?: string;
  readonly visible?: boolean;
}

export type CanvasGrid = CanvasGridAppearance & (
  | { readonly kind: 'columns' | 'rows'; readonly count: number; readonly margin: number; readonly gutter: number }
  | { readonly kind: 'square'; readonly step: number }
);

export interface CanvasGuide {
  readonly id: string;
  readonly axis: 'x' | 'y';
  readonly position: number;
  readonly color?: string;
}

export interface CanvasScreen extends CanvasPosition {
  readonly revision?: number;
  readonly frame?: 'phone' | 'tablet' | 'desktop';
  readonly id: string;
  readonly title?: string;
  readonly html: string;
  readonly css?: string;
  readonly viewportWidth: number;
  readonly grids?: readonly CanvasGrid[];
  readonly guides?: readonly CanvasGuide[];
  readonly width: number;
  readonly height: number;
}

interface CanvasItemFrame extends CanvasPosition {
  readonly id: string;
  readonly width: number;
  readonly height: number;
}

interface CanvasLegacyItem extends CanvasItemFrame {
  readonly kind: 'image' | 'note' | 'arrow' | 'box';
  readonly text?: string;
  readonly assetRef?: string;
}

export interface CanvasVectorPath {
  readonly d: string;
  readonly fillRule: 'nonzero' | 'evenodd';
  readonly viewWidth: number;
  readonly viewHeight: number;
}

export interface CanvasVectorItem extends CanvasItemFrame {
  readonly kind: 'vector';
  readonly path: CanvasVectorPath;
  readonly fill: `#${string}` | 'none';
  readonly stroke: `#${string}` | 'none';
  readonly text?: never;
  readonly assetRef?: never;
}

export type CanvasBoardItem = CanvasLegacyItem | CanvasVectorItem;

export interface CanvasDrawingElement {
  readonly id: string;
  readonly type: string;
  readonly x: number;
  readonly y: number;
  readonly version: number;
  readonly isDeleted?: boolean;
  readonly [key: string]: unknown;
}

export type CanvasFlowTrigger = 'click' | 'hover' | 'after-delay';

type CanvasFlowMotion = {
  readonly durationMs: number;
  readonly easing: 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';
};

export type CanvasFlowTransition =
  | { readonly kind: 'instant'; readonly durationMs?: never; readonly easing?: never; readonly direction?: never }
  | (CanvasFlowMotion & { readonly kind: 'dissolve' | 'smart'; readonly direction?: never })
  | (CanvasFlowMotion & { readonly kind: 'slide' | 'push'; readonly direction: 'left' | 'right' | 'up' | 'down' });

export interface CanvasHotspot {
  readonly id: string;
  readonly screenId: string;
  readonly handle: string;
  readonly action: 'navigate' | 'back' | 'overlay';
  readonly targetId?: string;
  readonly trigger?: CanvasFlowTrigger;
  readonly delayMs?: number;
  readonly transition?: CanvasFlowTransition;
}

export interface CanvasFlowState {
  readonly screenId: string;
  readonly history: readonly string[];
  readonly overlayId?: string;
}

/** A swap slot takes a board-local component ID as its instance value. */
export type CanvasComponentPropertyType = 'text' | 'boolean' | 'swap';

/** Exact choices for the axes of a component variant. */
export type CanvasVariantKey = Readonly<Record<string, string>>;

export interface CanvasComponentVariant {
  readonly key: CanvasVariantKey;
  readonly html: string;
}

export interface CanvasComponent {
  readonly id: string;
  readonly text: string;
  /** Authored inner HTML for rich instances. `data-prop` elements are filled from instance props. */
  readonly html?: string;
  /** Declared type of each `data-prop` slot name in `html`. */
  readonly properties?: Readonly<Record<string, CanvasComponentPropertyType>>;
  readonly variants?: readonly CanvasComponentVariant[];
}

export interface CanvasInstance {
  readonly screenId: string;
  readonly handle: string;
  readonly componentId: string;
  readonly override?: string;
  /** Omitted when the instance uses the base definition. */
  readonly variant?: CanvasVariantKey;
  /** Per-instance values for the definition's declared properties. A boolean slot shows when true. */
  readonly props?: Readonly<Record<string, string | boolean>>;
}

export interface CanvasToken {
  readonly name: string;
  readonly type: 'color' | 'length' | 'number';
  readonly value: string;
}

export interface CanvasSnapshot {
  readonly id: string;
  readonly revision: number;
  readonly startScreenId?: string;
  readonly screens: readonly CanvasScreen[];
  readonly screenTrash?: readonly { id: string; screen: CanvasScreen; deletedAt: number }[];
  readonly hotspots: readonly CanvasHotspot[];
  readonly components: readonly CanvasComponent[];
  readonly instances: readonly CanvasInstance[];
  readonly tokens: readonly CanvasToken[];
  readonly items: readonly CanvasBoardItem[];
  readonly drawing: readonly CanvasDrawingElement[];
}

export type CanvasTurnStatus = 'completed' | 'failed' | 'cancelled';
export type CanvasCheckpointStatus = CanvasTurnStatus | 'in-progress' | 'restore';

export interface CanvasCheckpoint {
  readonly id: string;
  readonly boardId: string;
  readonly principalId: string;
  readonly runId: string;
  readonly status: CanvasCheckpointStatus;
  readonly before: CanvasSnapshot;
  readonly after: CanvasSnapshot;
}

export interface CanvasChange {
  readonly id: string;
  readonly kind: 'screen' | 'hotspot' | 'component' | 'instance' | 'token' | 'item' | 'drawing' | 'flow';
  readonly change: 'added' | 'removed' | 'updated';
}

export interface CanvasMarkupGeometry {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly truncated: boolean;
}

export type CanvasMime = 'image/png' | 'application/pdf' | 'image/svg+xml';
export interface CanvasArtifact {
  readonly ref: string;
  readonly revision: number;
  readonly mime: CanvasMime;
  readonly geometry?: CanvasMarkupGeometry;
}

export interface CanvasInlineDeclaration {
  readonly property: string;
  readonly value: string;
  readonly important: boolean;
}

export interface CanvasMeasurement {
  readonly handle: string;
  /** Bounding rectangle in document CSS pixels. */
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly styles: Readonly<Record<string, string>>;
}

export interface CanvasScreenInspection {
  readonly revision: number;
  readonly screenId: string;
  readonly handle: string;
  readonly ancestors: readonly string[];
  readonly ancestryComplete: boolean;
  readonly measurementCoverage: 'unbound' | 'computed';
  readonly computed?: CanvasMeasurement;
  readonly declarations: readonly CanvasInlineDeclaration[];
  readonly references: readonly { property: string; name: string; value?: string }[];
  readonly matches: readonly (CanvasToken & { property: string })[];
  readonly instance?: CanvasInstance;
}

interface CanvasLayoutSpacing {
  readonly gap?: number;
  readonly padding?: number;
  readonly align?: 'start' | 'center' | 'end' | 'stretch';
  readonly justify?: 'start' | 'center' | 'end' | 'space-between';
}

export type CanvasLayoutContainer = { readonly mode: 'none' }
  | (CanvasLayoutSpacing & { readonly mode: 'stack'; readonly direction?: 'row' | 'column'; readonly wrap?: boolean })
  | (CanvasLayoutSpacing & { readonly mode: 'grid'; readonly columns: number; readonly rows?: number });

export type CanvasLayoutChild = { readonly sizing: 'hug' | 'fill' }
  | { readonly sizing: 'fixed'; readonly width: number; readonly height: number };

export type CanvasConstraintAxis = { readonly pin: 'start' | 'end'; readonly offset: number }
  | { readonly pin: 'center' }
  | { readonly pin: 'stretch' | 'scale'; readonly start: number; readonly end: number };

export type CanvasConstraints = { readonly position: 'static' | 'relative'; readonly horizontal?: never; readonly vertical?: never }
  | { readonly position: 'absolute'; readonly horizontal: CanvasConstraintAxis; readonly vertical: CanvasConstraintAxis };

export interface CanvasLayoutEntry {
  readonly handle: string;
  readonly mode: CanvasLayoutContainer['mode'] | 'unknown';
  readonly sizing: CanvasLayoutChild['sizing'] | 'unknown';
  readonly position: CanvasConstraints['position'] | 'unknown';
  readonly anchors?: { readonly horizontal: CanvasConstraintAxis; readonly vertical: CanvasConstraintAxis };
  readonly box?: CanvasMeasurement['box'];
  readonly declarations: readonly CanvasInlineDeclaration[];
}

export interface CanvasScreenLayout {
  readonly revision: number;
  readonly entries: readonly CanvasLayoutEntry[];
  readonly measurementCoverage: 'unbound' | 'computed';
}

/** One visible direct-text sample per unique, handled element. */
export type CanvasContrastSample = { readonly handle: string } & (
  | { readonly ratio: number; readonly largeText: boolean }
  | { readonly ratio: 'unknown' }
);

export interface CanvasLintFinding {
  readonly code: `canvas.lint.${string}`;
  readonly severity: 'error' | 'warning';
  readonly screenId: string;
  readonly handle?: string;
  readonly hotspotId?: string;
  readonly message: string;
}

export interface CanvasLintCoverage {
  readonly screenId: string;
  readonly source: 'full' | 'handled' | 'unsafe';
  readonly contrast: boolean;
  readonly audit: boolean;
}

export interface CanvasScreenLint {
  readonly revision: number;
  readonly findings: readonly CanvasLintFinding[];
  readonly coverage: readonly CanvasLintCoverage[];
  readonly truncated: boolean;
}
