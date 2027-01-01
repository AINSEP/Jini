import JSZip from 'jszip';
import { SaxesParser, type SaxesTagNS } from 'saxes';

const mathNamespace = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const wordNamespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

type FormulaNode = Record<string, unknown>;
type FormulaReader = (node: FormulaNode) => string;

function formulaTag(tag: SaxesTagNS) {
  const name = tag.uri === mathNamespace ? 'm:' + tag.local : tag.name;
  const attributes = Object.values(tag.attributes).map(attr => [
    '@_' + (attr.uri === mathNamespace ? 'm:' + attr.local : attr.name), attr.value,
  ]);
  const children: FormulaNode[] = [];
  return { children, node: { [name]: children, ':@': Object.fromEntries(attributes) } };
}

function equationRuns(xml: string, decode: FormulaReader) {
  const parser = new SaxesParser({ xmlns: true });
  const stack: ReturnType<typeof formulaTag>[] = [];
  const result: string[] = [];
  let start = 0;
  let cursor = 0;
  parser.on('opentag', tag => {
    if (!stack.length) {
      if (tag.uri !== mathNamespace || !['oMath', 'oMathPara'].includes(tag.local)) return;
      start = xml.lastIndexOf('<', parser.position - 1);
    }
    const frame = formulaTag(tag);
    stack.at(-1)?.children.push(frame.node);
    stack.push(frame);
  });
  parser.on('text', text => {
    stack.at(-1)?.children.push({ '#text': text });
  });
  parser.on('closetag', () => {
    const frame = stack.pop();
    if (!frame || stack.length) return;
    const formula = decode(frame.node);
    if (!formula) return;
    const text = formula.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    result.push(xml.slice(cursor, start), '<w:r xmlns:w="' + wordNamespace + '"><w:t>' + text + '</w:t></w:r>');
    cursor = parser.position;
  });
  parser.write(xml).close();
  return result.join('') + xml.slice(cursor);
}

/**
 * Prepare a DOCX after archive validation for readers that discard Word equations.
 * Keep the original for native editing. The returned copy uses LaTeX text and
 * labels conversions that cannot reproduce all of the original notation.
 */
export async function convertVerifiedDocxEquations({ bytes }: { bytes: Buffer }): Promise<Buffer> {
  const zip = await JSZip.loadAsync(bytes);
  const path = 'word/document.xml';
  const xml = await zip.file(path)!.async('string');
  if (!xml.includes('oMath') || !xml.includes(mathNamespace)) return bytes;
  const { ommlToLatex, ommlToMathML } = await import('@quirekit/math-omml');
  const { MathMLToLaTeX } = await import('mathml-to-latex');
  const converted = equationRuns(xml, node => {
    const exact = ommlToLatex(node);
    if (exact.ok) return '$' + exact.latex + '$';
    const latex = MathMLToLaTeX.convert(ommlToMathML(node).mathml);
    return latex ? '[approximate] $' + latex + '$' : '[Word equation]';
  });
  if (converted === xml) return bytes;
  zip.file(path, converted);
  return zip.generateAsync({ type: 'nodebuffer' });
}
