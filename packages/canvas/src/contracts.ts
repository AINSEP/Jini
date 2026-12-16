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

export interface CanvasInlineDeclaration {
  readonly property: string;
  readonly value: string;
  readonly important: boolean;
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
