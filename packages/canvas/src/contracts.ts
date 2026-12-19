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

export type CanvasMime = 'image/png' | 'application/pdf';
export interface CanvasArtifact {
  readonly ref: string;
  readonly revision: number;
  readonly mime: CanvasMime;
  readonly geometry?: CanvasMarkupGeometry;
}
