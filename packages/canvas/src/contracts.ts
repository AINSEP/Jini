export interface CanvasPosition {
  readonly x: number;
  readonly y: number;
  readonly scale?: number;
}

export type CanvasGridKind = 'columns' | 'rows' | 'grid';

/** A layout grid painted over one screen. Every field except the identity and track values is optional. */
export interface CanvasGrid {
  readonly id: string;
  readonly kind: CanvasGridKind;
  readonly count: number;
  readonly gutter: number;
  readonly margin: number;
  readonly offset?: number;
  readonly visible?: boolean;
  readonly color?: string;
}

export type CanvasGuideAxis = 'x' | 'y';

/** A ruler guide on one screen, positioned in screen CSS pixels. */
export interface CanvasGuide {
  readonly id: string;
  readonly axis: CanvasGuideAxis;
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
  readonly width: number;
  readonly height: number;
  /** Optional so snapshots stored before layout grids existed keep loading. */
  readonly grids?: readonly CanvasGrid[];
  /** Optional so snapshots stored before ruler guides existed keep loading. */
  readonly guides?: readonly CanvasGuide[];
}

export type CanvasFillRule = 'nonzero' | 'evenodd';

export interface CanvasVectorPath {
  readonly d: string;
  /** SVG fill rule for self-intersecting or holed paths. Absent means nonzero. */
  readonly fillRule?: CanvasFillRule;
}

export interface CanvasBoardItem extends CanvasPosition {
  readonly id: string;
  readonly kind: 'image' | 'note' | 'arrow' | 'box' | 'vector';
  readonly width: number;
  readonly height: number;
  readonly text?: string;
  readonly assetRef?: string;
  /** Present on vector items. Optional so snapshots written before vectors keep loading. */
  readonly path?: CanvasVectorPath;
  readonly fill?: string;
  readonly stroke?: string;
}

export interface CanvasDrawingElement {
  readonly id: string;
  readonly type: string;
  readonly x: number;
  readonly y: number;
  readonly version: number;
  readonly isDeleted?: boolean;
  readonly [key: string]: unknown;
}

export interface CanvasHotspot {
  readonly id: string;
  readonly screenId: string;
  readonly handle: string;
  readonly action: 'navigate' | 'back' | 'overlay';
  readonly targetId?: string;
}

export interface CanvasFlowState {
  readonly screenId: string;
  readonly history: readonly string[];
  readonly overlayId?: string;
}

export type CanvasComponentPropertyType = 'text' | 'boolean';

export interface CanvasComponent {
  readonly id: string;
  readonly text: string;
  /** Authored inner HTML for rich instances. `data-prop` elements are filled from instance props. */
  readonly html?: string;
  /** Declared type of each `data-prop` slot name in `html`. */
  readonly properties?: Readonly<Record<string, CanvasComponentPropertyType>>;
}

export interface CanvasInstance {
  readonly screenId: string;
  readonly handle: string;
  readonly componentId: string;
  readonly override?: string;
  /** Per-instance values for the definition's declared properties. A boolean slot shows when true. */
  readonly props?: Readonly<Record<string, string | boolean>>;
}

export interface CanvasToken {
  readonly name: string;
  readonly type: 'color' | 'length' | 'number';
  readonly value: string;
}

export interface CanvasInlineDeclaration {
  readonly property: string;
  readonly value: string;
  readonly important: boolean;
}

export interface CanvasTokenReference {
  readonly property: string;
  readonly name: string;
  /** Board token value. Absent when the referenced token is not defined on this board. */
  readonly value?: string;
}

export interface CanvasProbableToken {
  readonly property: string;
  readonly name: string;
  readonly type: CanvasToken['type'];
  readonly value: string;
}

export interface CanvasInspectBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CanvasComputedInspection {
  readonly box: CanvasInspectBox;
  readonly styles: Readonly<Record<string, string>>;
}

export interface CanvasInspection {
  readonly revision: number;
  readonly screenId: string;
  readonly handle: string;
  readonly declarations: readonly CanvasInlineDeclaration[];
  readonly tokens: readonly CanvasTokenReference[];
  readonly probableTokens: readonly CanvasProbableToken[];
  /** Outermost handled ancestor first. Empty when no handled element wraps this handle. */
  readonly ancestorPath: readonly string[];
  readonly instance?: CanvasInstance;
  /** Present only when the host bound an inspect port. */
  readonly computed?: CanvasComputedInspection;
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

export type CanvasLayoutMode = 'stack' | 'grid' | 'block' | 'none';
export type CanvasLayoutSizing = 'hug' | 'fill' | 'fixed' | 'auto';
export type CanvasHorizontalAnchor = 'left' | 'right' | 'center' | 'stretch' | 'scale' | 'auto';
export type CanvasVerticalAnchor = 'top' | 'bottom' | 'center' | 'stretch' | 'scale' | 'auto';

export interface CanvasLayoutBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CanvasLayoutMeasurement {
  readonly handle: string;
  readonly box: CanvasLayoutBox;
}

/** Derived from one element's inline declarations; geometry is optional and host-measured. */
export interface CanvasLayoutEntry {
  readonly handle: string;
  readonly mode: CanvasLayoutMode;
  readonly display: string;
  readonly position: string;
  readonly sizing: CanvasLayoutSizing;
  readonly direction?: string;
  readonly gap?: string;
  readonly align?: string;
  readonly justify?: string;
  readonly wrap?: boolean;
  readonly columns?: number;
  readonly horizontal?: CanvasHorizontalAnchor;
  readonly vertical?: CanvasVerticalAnchor;
  /** Present only when the host bound a layout port. */
  readonly box?: CanvasLayoutBox;
}

export interface CanvasLayoutReport {
  readonly revision: number;
  readonly screenId: string;
  readonly handles: readonly CanvasLayoutEntry[];
}

export type CanvasMime = 'image/png' | 'application/pdf' | 'image/svg+xml';
export interface CanvasArtifact {
  readonly ref: string;
  readonly revision: number;
  readonly mime: CanvasMime;
  readonly geometry?: CanvasMarkupGeometry;
}

export type CanvasLintRule =
  | 'token-drift'
  | 'image-alt'
  | 'interactive-name'
  | 'unstable-handle'
  | 'duplicate-handle'
  | 'dangling-hotspot'
  | 'contrast'
  | 'a11y';

/** A patchElement payload that resolves the finding when merged into its input. */
export interface CanvasLintFix {
  readonly text?: string;
  readonly style?: Readonly<Record<string, string>>;
}

export interface CanvasLintFinding {
  readonly rule: CanvasLintRule;
  readonly severity: 'error' | 'warning';
  readonly message: string;
  readonly screenId?: string;
  /** Stable handle to pass to design.screen.patchElement, when the finding targets one element. */
  readonly handle?: string;
  readonly hotspotId?: string;
  readonly details?: Readonly<Record<string, string | number | boolean>>;
  readonly fix?: CanvasLintFix;
}

/** Findings are valid only for the board revision they were computed from. */
export interface CanvasLintReport {
  readonly revision: number;
  readonly findings: readonly CanvasLintFinding[];
}
