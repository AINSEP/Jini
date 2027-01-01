import { Parser } from "htmlparser2";

interface Span { startOffset: number; endOffset: number }
export interface HtmlElementSpan {
  tagName: string;
  name?: string;
  startTag: Span;
  endTag?: Span;
  parent?: string;
}

/** Collect authored offsets without serializing markup or treating template contents as live controls.
 * @complexity O(html.length) time and space.
 */
export function htmlOffsets(html: string): HtmlElementSpan[] {
  const result: HtmlElementSpan[] = [];
  const stack: HtmlElementSpan[] = [];
  let templates = 0;
  const span = () => ({ startOffset: parser.startIndex, endOffset: parser.endIndex + 1 });
  const parser: Parser = new Parser({
    onopentag(tagName, attributes) {
      const parent = stack.at(-1)?.tagName;
      const element = {
        tagName, startTag: span(), ...(parent ? { parent } : {}),
        ...(Object.hasOwn(attributes, "name") ? { name: attributes.name! } : {}),
      };
      stack.push(element);
      if (tagName === "template") templates++;
      if (!templates) result.push(element);
    },
    onclosetag(tagName, implied) {
      const element = stack.pop();
      if (tagName === "template") templates--;
      if (element && !implied) element.endTag = span();
    },
  });
  parser.end(html);
  return result;
}
