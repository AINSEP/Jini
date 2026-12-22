import { oneLine } from './office-xml.js';
import type { PptxPresentation, PptxTheme } from './pptx.js';
import type { PptxShape, PptxSurface, PptxTextStyle } from './pptx-shapes.js';

// Names come from the file. Keep them short, because every slide repeats the name of its layout.
const quoted = (name: string | undefined): string => JSON.stringify(oneLine(name ?? '').slice(0, 200) || 'Untitled');

function styleParts(style: PptxTextStyle | undefined): string[] {
  return [...(style?.points ? [`${style.points} pt`] : []), ...(style?.bold ? ['bold'] : []), ...(style?.color ? [`text ${style.color}`] : [])];
}

function shapeLines({ shape, prompts }: { shape: PptxShape; prompts: boolean }): string[] {
  const { box, fill, style } = shape;
  const position = box ? ` at ${box.x}, ${box.y}, ${box.width}, ${box.height}` : '';
  const look = [...(fill ? [`fill ${fill}`] : []), ...styleParts(style)].map(part => `, ${part}`).join('');
  const text = shape.placeholder && !prompts ? [] : shape.text;
  return [`- ${shape.placeholder ?? shape.kind}${position}${look}${text.length ? ':' : ''}`, ...text.map(line => `    ${line}`)];
}

/** Leave out placeholder prompts such as "Click to edit", which are not content. */
function surfaceLines(surface: PptxSurface, { prompts = false }: { prompts?: boolean } = {}): string[] {
  return [...(surface.background ? [`Background: ${surface.background}`] : []), ...surface.shapes.flatMap(shape => shapeLines({ shape, prompts }))];
}

function themeLines(theme: PptxTheme): string[] {
  const colors = Object.entries(theme.colors).map(([name, color]) => `${name} ${color}`).join(', ');
  const { heading, body } = theme.fonts;
  const styles = ([['Title', theme.titleStyle], ['Body', theme.bodyStyle]] as const)
    .flatMap(([label, style]) => style ? [`${label} text: ${styleParts(style).join(', ')}`] : []);
  return ['', `## Theme ${quoted(theme.name)}`, ...(colors ? [`Colors: ${colors}`] : []),
    ...(heading || body ? [`Fonts: headings ${quoted(heading ?? body)}, body ${quoted(body ?? heading)}`] : []), ...styles,
    'On every slide, unless its layout differs:', ...surfaceLines(theme),
    ...theme.layouts.flatMap(layout => ['', `### Layout ${quoted(layout.name)}`, ...surfaceLines(layout)])];
}

/** Write the slides first, then the design a new deck can follow. */
export function describePptx({ size, slides, themes }: PptxPresentation): string {
  const content = slides.flatMap((slide, index) => ['', `## Slide ${index + 1} (layout ${quoted(slide.layout)}${slide.hidden ? ', hidden' : ''})`,
    ...surfaceLines(slide, { prompts: true }), ...(slide.notes.length ? ['- speaker notes:', ...slide.notes.map(line => `    ${line}`)] : [])]);
  return [`PowerPoint file: ${slides.length} slides, ${size.width} x ${size.height} pt.`,
    'Positions are left, top, width, height in percent of the slide.', ...content, '', '# Design', ...themes.flatMap(themeLines)].join('\n');
}
