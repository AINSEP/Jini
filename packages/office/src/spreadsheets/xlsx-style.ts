import type { Alignment, Border, Borders, Color, Style } from 'exceljs';
import type { IBorderStyleData, IColorStyle, IStyleData } from '@univerjs/core';

/** Indexed by the grid's border style number. */
const lineStyles: readonly (Border['style'] | undefined)[] = [undefined, 'thin', 'hair', 'dotted', 'dashed', 'dashDot', 'dashDotDot',
  'double', 'medium', 'mediumDashed', 'mediumDashDot', 'mediumDashDotDot', 'slantDashDot', 'thick'];
const borderSides = [['t', 'top'], ['r', 'right'], ['b', 'bottom'], ['l', 'left']] as const;

const horizontal: readonly (Alignment['horizontal'] | undefined)[] = [undefined, 'left', 'center', 'right', 'justify'] as const;
const vertical = [undefined, 'top', 'middle', 'bottom'] as const;

function gridColor(color?: Partial<Color>): IColorStyle | undefined {
  const argb = color?.argb;
  if (!argb || !/^[\da-f]{8}$/iu.test(argb)) return undefined;
  const alpha = argb.slice(0, 2);
  return { rgb: '#' + argb.slice(2) + (alpha.toLowerCase() === 'ff' ? '' : alpha) };
}

export function excelColor(color?: IColorStyle | null | void): Partial<Color> | undefined {
  const rgb = color?.rgb?.trim() ?? '';
  const hex = hexColor(rgb);
  // CSS hex writes alpha last, while Excel writes alpha first.
  if (hex) return { argb: ((hex.slice(6) || 'FF') + hex.slice(0, 6)).toUpperCase() };
  const argb = functionalColor(rgb);
  return argb === undefined ? undefined : { argb };
}

function hexColor(color: string) {
  const hex = color.replace(/^#/u, '');
  if (/^[\da-f]{3,4}$/iu.test(hex)) return [...hex].map(digit => digit + digit).join('');
  if (/^[\da-f]{6}(?:[\da-f]{2})?$/iu.test(hex)) return hex;
}

function colorByte(value: number) {
  return Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, '0').toUpperCase();
}

function colorComponent(component: string, scale: number) {
  return component.endsWith('%') ? (Number(component.slice(0, -1)) / 100) * 255 : Number(component) * scale;
}

function functionalColor(rgb: string) {
  const functionBody = /^rgba?\((.*)\)$/iu.exec(rgb)?.[1];
  // Both the comma and space forms are produced by browser color controls.
  if (functionBody === undefined) return undefined;
  const components = functionBody.trim().replace(/\s*[,/]\s*/gu, ' ').split(/\s+/u);
  if (components.length < 3 || components.length > 4) return undefined;
  if (!components.every(component => /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)%?$/u.test(component))) return undefined;
  const [red, green, blue, alpha = '1'] = components as [string, string, string, string?];
  return colorByte(colorComponent(alpha, 255)) +
    [red, green, blue].map(component => colorByte(colorComponent(component, 1))).join('');
}

function solidColor(fill?: Style['fill']) {
  return fill?.type === 'pattern' && fill.pattern === 'solid' ? gridColor(fill.fgColor) : undefined;
}

function baselineToGrid({ vertAlign }: NonNullable<Style['font']> | Record<string, never>): IStyleData {
  return vertAlign ? { va: vertAlign === 'subscript' ? 2 : 3 } : {};
}

function baselineFromGrid({ va }: IStyleData): Pick<NonNullable<Style['font']>, 'vertAlign'> {
  if (va === 2) return { vertAlign: 'subscript' };
  return va === 3 ? { vertAlign: 'superscript' } : {};
}

function fontToGrid(font: Style['font'] = {}): IStyleData {
  const cl = gridColor(font.color);
  return {
    ...(font.bold && { bl: 1 }),
    ...(font.italic && { it: 1 }),
    ...(font.underline && { ul: { s: 1 } }),
    ...(font.strike && { st: { s: 1 } }),
    ...baselineToGrid(font),
    ...(font.size && { fs: font.size }),
    ...(font.name && { ff: font.name }),
    ...(cl && { cl }),
  };
}

function bordersToGrid(border: Partial<Borders> = {}): IStyleData['bd'] {
  const entries = borderSides.flatMap(([key, side]) => {
    const line = border[side];
    const s = lineStyles.indexOf(line?.style);
    return s > 0 ? [[key, { s, cl: gridColor(line?.color) ?? { rgb: '#000000' } }] as const] : [];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function bordersFromGrid(borders: IStyleData['bd'], base: Partial<Borders> = {}) {
  const lines = borderSides.flatMap(([key, side]) => {
    const line = borders?.[key] as IBorderStyleData | null | undefined;
    const style = lineStyles[line?.s ?? 0];
    const color = excelColor(line?.cl);
    return style ? [[side, { style, ...(color && { color }) }] as const] : [];
  });
  return { ...base, ...Object.fromEntries(lines) };
}

/** Excel counts text angles counter-clockwise, the grid clockwise. */
function rotationToGrid({ textRotation }: Partial<Alignment>): IStyleData['tr'] {
  if (textRotation === 'vertical') return { a: 0, v: 1 };
  return textRotation ? { a: -textRotation } : undefined;
}

function rotationFromGrid(rotation: IStyleData['tr']) {
  if (rotation?.v) return 'vertical' as const;
  return rotation?.a ? -rotation.a : undefined;
}

export function toGridStyle({ font, fill, alignment = {}, numFmt, border }: Partial<Style>): IStyleData {
  const bd = bordersToGrid(border);
  const tr = rotationToGrid(alignment);
  const bg = solidColor(fill);
  const ht = horizontal.indexOf(alignment.horizontal as (typeof horizontal)[number]);
  const vt = vertical.indexOf(alignment.vertical as (typeof vertical)[number]);
  return {
    ...fontToGrid(font),
    ...(bg && { bg }),
    ...(bd && { bd }),
    ...(tr && { tr }),
    ...(ht > 0 && { ht }),
    ...(vt > 0 && { vt }),
    ...(alignment.wrapText && { tb: 3 }),
    ...(numFmt && numFmt.toLowerCase() !== 'general' && { n: { pattern: numFmt } }),
  };
}

function remainingFont(font: Style['font'] = {}) {
  const { bold: _bold, italic: _italic, underline: _underline, strike: _strike, vertAlign: _vertAlign, size: _size, name: _name, color, ...rest } = font;
  return { ...rest, ...(color && !gridColor(color) && { color: { ...color } }) };
}

function remainingAlignment(alignment: Partial<Alignment> = {}) {
  const { horizontal: h, vertical: v, wrapText: _wrap, textRotation: _rotation, ...rest } = alignment;
  return { ...rest,
    ...(h && !horizontal.some(value => value === h) && { horizontal: h }),
    ...(v && !vertical.some(value => value === v) && { vertical: v }),
  };
}

/** The borders the grid does not draw: all of them for a grid imported before it showed any. */
function remainingBorder(border: Style['border'] | undefined, gridHasBorders: boolean) {
  if (!gridHasBorders) return border ?? {};
  const { top: _top, right: _right, bottom: _bottom, left: _left, ...rest } = border ?? {};
  return rest;
}

/** Keep the properties the grid cannot represent, including on copies without a template. */
export function remainingStyle(source: Partial<Style>, gridHasBorders = true): Partial<Style> {
  const { numFmt: _numFmt, font, alignment, fill, border, ...rest } = source;
  const nextBorder = remainingBorder(border as Style['border'] | undefined, gridHasBorders);
  const nextFont = remainingFont(font);
  const nextAlignment = remainingAlignment(alignment);
  return {
    ...rest,
    ...(Object.keys(nextFont).length && { font: nextFont }),
    ...(Object.keys(nextBorder).length && { border: nextBorder }),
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
    ...baselineFromGrid(style),
    ...(style.fs && { size: style.fs }),
    ...(style.ff && { name: style.ff }),
    ...(color && { color }),
  };
}

function excelAlignment(grid: IStyleData, base?: Partial<Alignment>) {
  const h = horizontal[grid.ht ?? 0];
  const v = vertical[grid.vt ?? 0];
  const textRotation = rotationFromGrid(grid.tr);
  return { ...base, ...(h && { horizontal: h }), ...(v && { vertical: v }), ...(grid.tb === 3 && { wrapText: true }),
    ...(textRotation !== undefined && { textRotation }) };
}

export function fromGridStyle({ grid, residual }: { grid: IStyleData; residual: Partial<Style> }): Partial<Style> {
  const fgColor = excelColor(grid.bg);
  const alignment = excelAlignment(grid, residual.alignment);
  const font = fontFromGrid(grid, residual.font);
  const border = bordersFromGrid(grid.bd, residual.border);
  // ExcelJS shares imported style objects across cells and with rows and columns.
  return structuredClone({
    ...residual,
    ...(Object.keys(alignment).length && { alignment }),
    ...(Object.keys(font).length && { font }),
    ...(Object.keys(border).length && { border }),
    ...(fgColor && { fill: { type: 'pattern', pattern: 'solid', fgColor } as const }),
    ...(grid.n?.pattern && { numFmt: grid.n.pattern }),
  });
}
