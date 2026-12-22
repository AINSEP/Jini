import JSZip from 'jszip';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
const names = 'xmlns:a="urn:a" xmlns:p="urn:p" xmlns:r="urn:r"';
const link = (id: string, type: string, target: string, extra = '') => `<Relationship Id="${id}" Type="http://example.test/relationships/${type}" Target="${target}"${extra}/>`;
const links = (...items: string[]) => `<Relationships>${items.join('')}</Relationships>`;
const frame = (x: number, y: number, cx: number, cy: number) => `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`;
const words = (text: string, style = '') => `<p:txBody>${style}<a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody>`;
const holder = (type: string) => `<p:nvSpPr><p:cNvPr id="2" name="x"/><p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr>`;
const tree = (shapes: string, background = '') => `${background}<p:spTree>${shapes}</p:spTree>`;

/** A 1000 x 500 unit company template with one theme, one layout and two slides. */
export const templateParts: Readonly<Record<string, string | Buffer>> = {
  '[Content_Types].xml': `<Types><Default Extension="png" ContentType="image/png"/>
    <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`,
  '_rels/.rels': links(link('r1', 'officeDocument', 'ppt/presentation.xml')),
  'ppt/presentation.xml': `<p:presentation ${names}><p:sldMasterIdLst><p:sldMasterId id="1" r:id="m1"/></p:sldMasterIdLst>
    <p:sldIdLst><p:sldId id="256" r:id="s2"/><p:sldId id="257" r:id="s1"/></p:sldIdLst><p:sldSz cx="12700000" cy="6350000"/></p:presentation>`,
  'ppt/_rels/presentation.xml.rels': links(link('m1', 'slideMaster', 'slideMasters/master1.xml'), link('s1', 'slide', 'slides/slide1.xml'), link('s2', 'slide', '/ppt/slides/slide2.xml')),
  'ppt/theme/theme1.xml': `<a:theme ${names} name="Northwind"><a:themeElements>
    <a:clrScheme name="c"><a:dk1><a:sysClr val="windowText" lastClr="101010"/></a:dk1><a:lt1><a:srgbClr val="ffffff"/></a:lt1><a:accent1><a:srgbClr val="0B5FFF"/></a:accent1></a:clrScheme>
    <a:fontScheme name="f"><a:majorFont><a:latin typeface="Georgia"/></a:majorFont><a:minorFont><a:latin typeface="Verdana"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`,
  'ppt/slideMasters/master1.xml': `<p:sldMaster ${names}><p:cSld>${tree(
    `<p:pic><p:blipFill><a:blip r:embed="logo"/></p:blipFill><p:spPr>${frame(11_430_000, 0, 1_270_000, 635_000)}</p:spPr></p:pic>
     <p:sp>${holder('title')}<p:spPr>${frame(635_000, 635_000, 11_430_000, 635_000)}</p:spPr>${words('Click to edit')}</p:sp>`,
    '<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>')}</p:cSld>
    <p:clrMap bg1="lt1" tx1="dk1"/><p:sldLayoutIdLst><p:sldLayoutId id="1" r:id="l1"/></p:sldLayoutIdLst>
    <p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="4000" b="1"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle></p:txStyles></p:sldMaster>`,
  'ppt/slideMasters/_rels/master1.xml.rels': links(link('t', 'theme', '../theme/theme1.xml'), link('l1', 'slideLayout', '../slideLayouts/layout1.xml'), link('logo', 'image', '../media/logo.png')),
  'ppt/media/logo.png': png,
  'ppt/slideLayouts/layout1.xml': `<p:sldLayout ${names}><p:cSld name="Cover">${tree(
    `<p:sp>${holder('ctrTitle')}<p:spPr>${frame(1_270_000, 1_270_000, 6_350_000, 1_270_000)}</p:spPr>${words('Click to edit', '<a:lstStyle><a:lvl1pPr><a:defRPr sz="5400"/></a:lvl1pPr></a:lstStyle>')}</p:sp>`)}</p:cSld></p:sldLayout>`,
  'ppt/slideLayouts/_rels/layout1.xml.rels': links(link('m', 'slideMaster', '../slideMasters/master1.xml')),
  'ppt/slides/slide1.xml': `<p:sld ${names} show="0"><p:cSld>${tree(
    `<p:graphicFrame><p:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="3175000"/></p:xfrm><a:graphic><a:graphicData><a:tbl>
      <a:tr><a:tc><a:txBody><a:p><a:r><a:t>Channel</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>Spend</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
     </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`)}</p:cSld></p:sld>`,
  'ppt/slides/_rels/slide1.xml.rels': links(link('l', 'slideLayout', '../slideLayouts/layout1.xml')),
  'ppt/slides/slide2.xml': `<p:sld ${names}><p:cSld>${tree(
    `<p:sp>${holder('ctrTitle')}<p:spPr/>${words('Q4 results')}</p:sp>
     <p:grpSp><p:grpSpPr><a:xfrm><a:off x="6350000" y="0"/><a:ext cx="6350000" cy="6350000"/><a:chOff x="0" y="0"/><a:chExt cx="100" cy="100"/></a:xfrm></p:grpSpPr>
       <p:sp><p:spPr>${frame(50, 50, 50, 50)}<a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="accent1"><a:lumMod val="75000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:srgbClr val="FFFFFF"/></a:gs></a:gsLst></a:gradFill></p:spPr></p:sp></p:grpSp>
     <p:pic><p:blipFill><a:blip r:link="web"/></p:blipFill><p:spPr/></p:pic>`)}</p:cSld></p:sld>`,
  'ppt/slides/_rels/slide2.xml.rels': links(link('l', 'slideLayout', '../slideLayouts/layout1.xml'), link('n', 'notesSlide', '../notesSlides/notes2.xml'), link('web', 'image', 'https://example.test/logo.png', ' TargetMode="External"')),
  'ppt/notesSlides/notes2.xml': `<p:notes ${names}><p:cSld>${tree(`<p:sp>${holder('sldNum')}${words('2')}</p:sp><p:sp>${holder('body')}${words('Thank the team')}</p:sp>`)}</p:cSld></p:notes>`,
};

export async function pptxTemplate(changes: Readonly<Record<string, string | Buffer>> = {}): Promise<Buffer> {
  const zip = new JSZip();
  for (const [path, content] of Object.entries({ ...templateParts, ...changes })) zip.file(path, content);
  return zip.generateAsync({ type: 'nodebuffer' });
}
