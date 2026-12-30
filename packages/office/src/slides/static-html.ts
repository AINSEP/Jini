import { parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5';
import { libraryAsset, type DeckStyle, type SlideContent } from '../slides.js';

// Only passive layout and SVG geometry. In particular there are no browsing contexts, forms,
// navigable links, animations that can change URL attributes, or user-supplied meta directives.
const tags: ReadonlySet<string> = new Set(`abbr address article aside b blockquote br caption cite code col colgroup dd del div dl dt em figcaption figure footer
  h1 h2 h3 h4 h5 h6 header hgroup hr i img ins kbd li main mark nav ol p pre q s samp section small span strong style sub sup table tbody td tfoot th thead time tr u ul var wbr
  svg g defs desc title circle ellipse line path polygon polyline rect text tspan linearGradient radialGradient stop clipPath mask pattern`.split(/\s+/u));
const attributes: ReadonlySet<string> = new Set(`id class style role title lang dir alt width height span colspan rowspan scope src xmlns viewBox
  preserveAspectRatio x y x1 x2 y1 y2 cx cy fx fy r rx ry d points transform fill fill-rule fill-opacity stroke stroke-width
  stroke-linecap stroke-linejoin stroke-dasharray stroke-opacity opacity font-size font-family font-weight text-anchor
  dominant-baseline offset stop-color stop-opacity gradientUnits gradientTransform patternUnits patternTransform
  clip-path clipPathUnits mask maskUnits`.split(/\s+/u));
const raster = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/u;

// Passive HTML wrappers that models often write. Only the wrapper is dropped; its children are cleaned as usual.
// Every other unlisted element (scripts, frames, embeds, templates, raw text) is removed with its contents.
const unwrappable: ReadonlySet<string> = new Set(`a acronym bdi bdo big center data details dfn fieldset
  figure font form label legend menu nobr rp rt ruby search summary tt`.split(/\s+/u));
const htmlNamespace = 'http://www.w3.org/1999/xhtml';
const svgNamespace = 'http://www.w3.org/2000/svg';

type Parent = DefaultTreeAdapterTypes.ParentNode;
type Child = DefaultTreeAdapterTypes.ChildNode;
type Element = DefaultTreeAdapterTypes.Element;

// SVG and MathML parse differently, so nothing outside the HTML namespace is unwrapped. Custom elements have a hyphen.
// The one exception is an SVG link: the text it labels stays and the link goes with its address.
const unwraps = ({ tagName, namespaceURI }: Element) => namespaceURI === htmlNamespace
  ? unwrappable.has(tagName) || tagName.includes('-')
  : namespaceURI === svgNamespace && tagName === 'a';

function cleanAttributes(node: Element) {
  node.attrs = node.attrs.filter(({ name, value, namespace }) => {
    if (namespace || name === 'data-current') return false;
    if (name === 'src') return node.tagName === 'img' && (raster.test(value) || libraryAsset.safeParse(value).success);
    return attributes.has(name) || name.startsWith('aria-') || name.startsWith('data-');
  });
}

/** The nodes that stay in the place of `node`. The depth limit also counts dropped wrappers. */
function cleanNode(node: Child, depth: number): Child[] {
  if (node.nodeName === '#text') return [node];
  if (!('tagName' in node) || depth >= 80) return [];
  if (!tags.has(node.tagName)) {
    if (!unwraps(node)) return [];
    clean(node, depth + 1);
    return node.childNodes;
  }
  if (node.tagName === 'style' && node.namespaceURI !== htmlNamespace) return [];
  cleanAttributes(node);
  clean(node, depth + 1);
  return [node];
}

export function clean(parent: Parent, depth = 0) {
  parent.childNodes = parent.childNodes.flatMap((node) => cleanNode(node, depth));
  for (const node of parent.childNodes) node.parentNode = parent;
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
