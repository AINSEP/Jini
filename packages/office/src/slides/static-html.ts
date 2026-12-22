import { parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5';
import { libraryAsset, type DeckStyle, type SlideContent } from '../slides.js';

// Only passive layout and SVG geometry. In particular there are no browsing contexts, forms,
// navigable links, animations that can change URL attributes, or user-supplied meta directives.
const tags: ReadonlySet<string> = new Set(`article aside b blockquote br caption code col colgroup dd del div dl dt em figcaption figure footer
  h1 h2 h3 h4 h5 h6 header hgroup hr i img ins li main mark nav ol p pre s section small span strong style sub sup table tbody td th thead time tr u ul
  svg g defs desc title circle ellipse line path polygon polyline rect text tspan linearGradient radialGradient stop clipPath mask pattern`.split(/\s+/u));
const attributes: ReadonlySet<string> = new Set(`id class style role title lang dir alt width height span colspan rowspan scope src xmlns viewBox
  preserveAspectRatio x y x1 x2 y1 y2 cx cy fx fy r rx ry d points transform fill fill-rule fill-opacity stroke stroke-width
  stroke-linecap stroke-linejoin stroke-dasharray stroke-opacity opacity font-size font-family font-weight text-anchor
  dominant-baseline offset stop-color stop-opacity gradientUnits gradientTransform patternUnits patternTransform
  clip-path clipPathUnits mask maskUnits`.split(/\s+/u));
const raster = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/u;

type Parent = DefaultTreeAdapterTypes.ParentNode;

function clean(parent: Parent, depth = 0) {
  parent.childNodes = parent.childNodes.filter((node) => {
    if (node.nodeName === '#text') return true;
    if (!('tagName' in node) || !tags.has(node.tagName) || depth >= 80) return false;
    if (node.tagName === 'style' && node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return false;
    node.attrs = node.attrs.filter(({ name, value, namespace }) => {
      if (namespace || name === 'data-current') return false;
      if (name === 'src') return node.tagName === 'img' && (raster.test(value) || libraryAsset.safeParse(value).success);
      return attributes.has(name) || name.startsWith('aria-') || name.startsWith('data-');
    });
    clean(node, depth + 1);
    return true;
  });
}

export function sanitizeSlideHtml(html: string) {
  const fragment = parseFragment(html);
  clean(fragment);
  return serialize(fragment).trim();
}

export const sanitizeSlide = (content: SlideContent): SlideContent =>
  content.layout === 'html' ? { ...content, html: sanitizeSlideHtml(content.html) } : content;
export const sanitizeStyle = (style: DeckStyle): DeckStyle =>
  ({ ...style, header: sanitizeSlideHtml(style.header), footer: sanitizeSlideHtml(style.footer) });
