import { vi } from 'vitest';

/** Older DOM test environments lack PointerEvent; this keeps the fields the sensor reads. */
export function stubPointerEvent(): void {
  if (typeof PointerEvent !== 'undefined') return;
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    readonly pointerType: string;
    readonly pointerId: number;
    readonly isPrimary: boolean;

    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerType = init.pointerType ?? '';
      this.pointerId = init.pointerId ?? 0;
      this.isPrimary = init.isPrimary ?? false;
    }
  });
}
