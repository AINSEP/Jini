export interface CanvasPosition {
  readonly x: number;
  readonly y: number;
  readonly scale?: number;
}

export interface CanvasScreen extends CanvasPosition {
  readonly id: string;
  readonly title?: string;
  readonly html: string;
  readonly css?: string;
  readonly viewportWidth: number;
  readonly width: number;
  readonly height: number;
}

export interface CanvasBoardItem extends CanvasPosition {
  readonly id: string;
  readonly kind: 'image' | 'note' | 'arrow' | 'box';
  readonly width: number;
  readonly height: number;
  readonly text?: string;
  readonly assetRef?: string;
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

export interface CanvasComponent {
  readonly id: string;
  readonly text: string;
}

export interface CanvasInstance {
  readonly screenId: string;
  readonly handle: string;
  readonly componentId: string;
  readonly override?: string;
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

export interface CanvasInlineDeclaration {
  readonly property: string;
  readonly value: string;
  readonly important: boolean;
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

export type CanvasMime = 'image/png' | 'application/pdf';
export interface CanvasArtifact {
  readonly ref: string;
  readonly revision: number;
  readonly mime: CanvasMime;
  readonly geometry?: CanvasMarkupGeometry;
}
