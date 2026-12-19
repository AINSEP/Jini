export type GridRect = { x: number; y: number; w: number; h: number };
export type GridLimits = {
  columns: number;
  minW: number;
  maxW: number;
  minH: number;
  maxH: number;
  maxY: number;
};

function checkLimits({ columns, minW, maxW, minH, maxH, maxY }: GridLimits): void {
  if (![columns, minW, maxW, minH, maxH].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new RangeError('Grid dimensions must be positive safe integers.');
  }
  if (!Number.isSafeInteger(maxY) || maxY < 0) throw new RangeError('Grid maxY must be a nonnegative safe integer.');
  if (minW > maxW || minH > maxH || minW > columns) throw new RangeError('Grid limits are incompatible.');
}

function checkCells({ x, y, w, h }: GridRect): void {
  if (![x, y, w, h].every(Number.isSafeInteger)) throw new RangeError('Grid rectangles must use safe integer cells.');
}

function addCells(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) throw new RangeError('Grid coordinate exceeds the safe integer range.');
  return sum;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Clamp dimensions before positions so the rectangle fits the available columns. */
export function clampGridRect({ rect, limits }: { rect: GridRect; limits: GridLimits }): GridRect {
  checkLimits(limits);
  checkCells(rect);
  const w = clamp(rect.w, limits.minW, Math.min(limits.maxW, limits.columns));
  const h = clamp(rect.h, limits.minH, limits.maxH);
  const x = clamp(rect.x, 0, limits.columns - w);
  const y = clamp(rect.y, 0, limits.maxY);
  addCells(y, h);
  return { x, y, w, h };
}

function gridSteps(delta: number, cellSize: number): number {
  if (!Number.isFinite(cellSize) || cellSize <= 0) throw new RangeError('Grid cell size must be positive and finite.');
  const steps = Math.round(delta / cellSize);
  if (!Number.isSafeInteger(steps)) throw new RangeError('Pixel travel must resolve to a safe integer grid step.');
  return steps;
}

export function moveGridRect(
  { rect, limits, mode, dx, dy }: { rect: GridRect; limits: GridLimits; mode: 'move' | 'resize'; dx: number; dy: number },
  options?: { cell: { width: number; height: number } },
): GridRect {
  checkCells(rect);
  const cell = options?.cell;
  const xSteps = cell ? gridSteps(dx, cell.width) : dx;
  const ySteps = cell ? gridSteps(dy, cell.height) : dy;
  if (!Number.isSafeInteger(xSteps) || !Number.isSafeInteger(ySteps)) throw new RangeError('Travel must use safe integer steps.');
  if (mode === 'move') {
    return clampGridRect({ rect: { ...rect, x: addCells(rect.x, xSteps), y: addCells(rect.y, ySteps) }, limits });
  }
  if (mode !== 'resize') throw new TypeError('Invalid grid travel mode.');
  return clampGridRect({ rect: { ...rect, w: addCells(rect.w, xSteps), h: addCells(rect.h, ySteps) }, limits });
}

function checkBlocker(rect: GridRect): void {
  checkCells(rect);
  if (rect.x < 0 || rect.y < 0 || rect.w <= 0 || rect.h <= 0) throw new RangeError('Invalid grid blocker.');
  addCells(rect.x, rect.w);
  addCells(rect.y, rect.h);
}

function overlaps(a: GridRect, b: GridRect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Slide to the first unblocked row at the clamped column. */
export function freeGridRect({ rect, others, limits }: {
  rect: GridRect; others: readonly GridRect[]; limits: GridLimits;
}): GridRect | null {
  const next = clampGridRect({ rect, limits });
  for (const blocker of others) checkBlocker(blocker);
  while (next.y <= limits.maxY) {
    const blocker = others.find(other => overlaps(next, other));
    if (!blocker) return next;
    // An overlap puts the blocker bottom strictly below the current row.
    next.y = blocker.y + blocker.h;
    if (next.y <= limits.maxY) addCells(next.y, next.h);
  }
  return null;
}
