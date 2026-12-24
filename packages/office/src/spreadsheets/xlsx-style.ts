import type { Alignment, Color, Style } from 'exceljs';
import type { IColorStyle, IStyleData } from '@univerjs/core';

const horizontal: readonly (Alignment['horizontal'] | undefined)[] = [undefined, 'left', 'center', 'right', 'justify'] as const;
const vertical = [undefined, 'top', 'middle', 'bottom'] as const;

function gridColor(color?: Partial<Color>): IColorStyle | undefined {
  const argb = color?.argb;
  if (!argb || !/^[\da-f]{8}$/iu.test(argb)) return undefined;
  const alpha = argb.slice(0, 2);
  return { rgb: '#' + argb.slice(2) + (alpha.toLowerCase() === 'ff' ? '' : alpha) };
}

function excelColor(color?: IColorStyle | null | void): Partial<Color> | undefined {
  const rgb = color?.rgb;
  if (!rgb || !/^#[\da-f]{6}(?:[\da-f]{2})?$/iu.test(rgb)) return undefined;
  return { argb: ((rgb.slice(7) || 'FF') + rgb.slice(1, 7)).toUpperCase() };
}

function solidColor(fill?: Style['fill']) {
  return fill?.type === 'pattern' && fill.pattern === 'solid' ? gridColor(fill.fgColor) : undefined;
}

function fontToGrid(font: Style['font'] = {}): IStyleData {
  const cl = gridColor(font.color);
  return {
    ...(font.bold && { bl: 1 }),
    ...(font.italic && { it: 1 }),
    ...(font.underline && { ul: { s: 1 } }),
    ...(font.strike && { st: { s: 1 } }),
    ...(font.size && { fs: font.size }),
    ...(font.name && { ff: font.name }),
    ...(cl && { cl }),
  };
}

export function toGridStyle({ font, fill, alignment = {}, numFmt }: Partial<Style>): IStyleData {
  const bg = solidColor(fill);
  const ht = horizontal.indexOf(alignment.horizontal as (typeof horizontal)[number]);
  const vt = vertical.indexOf(alignment.vertical as (typeof vertical)[number]);
  return {
    ...fontToGrid(font),
    ...(bg && { bg }),
    ...(ht > 0 && { ht }),
    ...(vt > 0 && { vt }),
    ...(alignment.wrapText && { tb: 3 }),
    ...(numFmt && numFmt.toLowerCase() !== 'general' && { n: { pattern: numFmt } }),
  };
}

function remainingFont(font: Style['font'] = {}) {
  const { bold: _bold, italic: _italic, underline: _underline, strike: _strike, size: _size, name: _name, color, ...rest } = font;
  return { ...rest, ...(color && !gridColor(color) && { color: { ...color } }) };
}

function remainingAlignment(alignment: Partial<Alignment> = {}) {
  const { horizontal: h, vertical: v, wrapText: _wrap, ...rest } = alignment;
  return { ...rest,
    ...(h && !horizontal.some(value => value === h) && { horizontal: h }),
    ...(v && !vertical.some(value => value === v) && { vertical: v }),
  };
}

/** Keep the properties the grid cannot represent, including on copies without a template. */
export function remainingStyle(source: Partial<Style>): Partial<Style> {
  const { numFmt: _numFmt, font, alignment, fill, ...rest } = source;
  const nextFont = remainingFont(font);
  const nextAlignment = remainingAlignment(alignment);
  return {
    ...rest,
    ...(Object.keys(nextFont).length && { font: nextFont }),
    ...(Object.keys(nextAlignment).length && { alignment: nextAlignment }),
    ...(fill && !solidColor(fill) && { fill }),
  };
}

function fontFromGrid(style: IStyleData, base?: Style['font']): Style['font'] {
  const color = excelColor(style.cl);
  return {
    ...base,
    ...(style.bl === 1 && { bold: true }),
    ...(style.it === 1 && { italic: true }),
    ...(style.ul?.s === 1 && { underline: true }),
    ...(style.st?.s === 1 && { strike: true }),
    ...(style.fs && { size: style.fs }),
    ...(style.ff && { name: style.ff }),
    ...(color && { color }),
  };
}

function excelAlignment(grid: IStyleData, base?: Partial<Alignment>) {
  const h = horizontal[grid.ht ?? 0];
  const v = vertical[grid.vt ?? 0];
  return { ...base, ...(h && { horizontal: h }), ...(v && { vertical: v }), ...(grid.tb === 3 && { wrapText: true }) };
}

export function fromGridStyle({ grid, residual }: { grid: IStyleData; residual: Partial<Style> }): Partial<Style> {
  const fgColor = excelColor(grid.bg);
  const alignment = excelAlignment(grid, residual.alignment);
  const font = fontFromGrid(grid, residual.font);
  // ExcelJS shares imported style objects across cells and with rows and columns.
  return structuredClone({
    ...residual,
    ...(Object.keys(alignment).length && { alignment }),
    ...(Object.keys(font).length && { font }),
    ...(fgColor && { fill: { type: 'pattern', pattern: 'solid', fgColor } as const }),
    ...(grid.n?.pattern && { numFmt: grid.n.pattern }),
  });
}
