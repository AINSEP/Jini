import type { ReactElement } from 'react';
import type {
  CanvasComputedInspection, CanvasInlineDeclaration, CanvasInspection, CanvasProbableToken, CanvasTokenReference,
} from '../contracts.js';

export interface InspectColourFormat {
  readonly label: string;
  readonly value: string;
}

export interface InspectColourInput {
  readonly value: string;
}

/** Host colour conversion, for example around culori. Return no formats for a non-colour value. */
export type InspectColourFormatter = (input: InspectColourInput) => readonly InspectColourFormat[];

export interface InspectPanelProps {
  readonly inspection: CanvasInspection;
  readonly formatColour?: InspectColourFormatter;
  readonly translate?: (text: string) => string;
}

type Translate = (text: string) => string;

const plainText: Translate = text => text;

function edges(styles: Readonly<Record<string, string>>, prefix: 'margin' | 'padding' | 'border'): string {
  return ['top', 'right', 'bottom', 'left']
    .map(side => styles[prefix === 'border' ? `border-${side}-width` : `${prefix}-${side}`] ?? '0')
    .join(' ');
}

function BoxModel({ computed, t }: { computed: CanvasComputedInspection; t: Translate }): ReactElement {
  const { box, styles } = computed;
  return <section aria-label={t('Box model')}>
    <h3>{t('Box model')}</h3>
    <dl>
      <div><dt>X</dt><dd>{box.x}px</dd></div>
      <div><dt>Y</dt><dd>{box.y}px</dd></div>
      <div><dt>{t('Width')}</dt><dd>{box.width}px</dd></div>
      <div><dt>{t('Height')}</dt><dd>{box.height}px</dd></div>
    </dl>
    <dl>
      {(['margin', 'border', 'padding'] as const).map(prefix => <div key={prefix}>
        <dt>{t(prefix)}</dt><dd>{edges(styles, prefix)}</dd>
      </div>)}
    </dl>
    {Object.keys(styles).length > 0 && <dl>
      {Object.entries(styles).map(([property, value]) => <div key={property}>
        <dt><code>{property}</code></dt><dd><code>{value}</code></dd>
      </div>)}
    </dl>}
  </section>;
}

function Declarations({ declarations, t }: { declarations: readonly CanvasInlineDeclaration[]; t: Translate }): ReactElement {
  return <section aria-label={t('Inline CSS')}>
    <h3>{t('Inline CSS')}</h3>
    {declarations.length === 0 ? <p>{t('No inline declarations.')}</p> : <table>
      <thead><tr><th>{t('Property')}</th><th>{t('Value')}</th></tr></thead>
      <tbody>{declarations.map((declaration, index) => <tr key={`${declaration.property}-${index}`}>
        <th scope="row"><code>{declaration.property}</code></th>
        <td><code>{declaration.value}</code>{declaration.important ? ' !important' : ''}</td>
      </tr>)}</tbody>
    </table>}
  </section>;
}

function References({ tokens, t }: { tokens: readonly CanvasTokenReference[]; t: Translate }): ReactElement {
  return <section aria-label={t('Token references')}>
    <h3>{t('Token references')}</h3>
    {tokens.length === 0 ? <p>{t('No token references.')}</p> : <ul>
      {tokens.map((token, index) => <li key={`${token.property}-${token.name}-${index}`}>
        <code>{token.property}</code>: <code>{token.name}</code>
        {token.value === undefined
          ? <> ({t('not defined on this board')})</>
          : <> → <code>{token.value}</code></>}
      </li>)}
    </ul>}
  </section>;
}

function Probable({ tokens, t }: { tokens: readonly CanvasProbableToken[]; t: Translate }): ReactElement {
  return <section aria-label={t('Probable tokens')}>
    <h3>{t('Probable tokens')}</h3>
    {tokens.length === 0 ? <p>{t('No literal value matches a board token.')}</p> : <ul>
      {tokens.map((token, index) => <li key={`${token.property}-${token.name}-${index}`}>
        <code>{token.property}</code>: <code>{token.value}</code> = <code>{token.name}</code> ({token.type})
      </li>)}
    </ul>}
  </section>;
}

function colourRows({ inspection, formatColour }: {
  inspection: CanvasInspection; formatColour?: InspectColourFormatter | undefined;
}): readonly (InspectColourFormat & { readonly source: string })[] {
  if (!formatColour) return [];
  const seen = new Set<string>();
  const result: (InspectColourFormat & { readonly source: string })[] = [];
  const add = (source: string, value: string): void => {
    for (const format of formatColour({ value })) {
      const key = `${source}\u0000${format.label}\u0000${format.value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ ...format, source });
    }
  };
  for (const declaration of inspection.declarations) add(declaration.property, declaration.value);
  for (const token of inspection.tokens) if (token.value !== undefined) add(token.name, token.value);
  return result;
}

function Colours({ inspection, formatColour, t }: {
  inspection: CanvasInspection; formatColour?: InspectColourFormatter | undefined; t: Translate;
}): ReactElement | null {
  const rows = colourRows({ inspection, formatColour });
  if (rows.length === 0) return null;
  return <section aria-label={t('Colour formats')}>
    <h3>{t('Colour formats')}</h3>
    <table>
      <thead><tr><th>{t('Source')}</th><th>{t('Format')}</th><th>{t('Value')}</th></tr></thead>
      <tbody>{rows.map((row, index) => <tr key={`${row.source}-${row.label}-${index}`}>
        <th scope="row"><code>{row.source}</code></th>
        <td>{row.label}</td>
        <td><code>{row.value}</code></td>
      </tr>)}</tbody>
    </table>
  </section>;
}

export function InspectPanel({ inspection, formatColour, translate }: InspectPanelProps): ReactElement {
  const t = translate ?? plainText;
  const { instance, computed } = inspection;
  return <section aria-label={t('Element inspector')}>
    <header>
      <p>{t('Screen')}: <code>{inspection.screenId}</code> · {t('Revision')}: {inspection.revision}</p>
      <nav aria-label={t('Ancestor path')}>
        <ol>{[...inspection.ancestorPath, inspection.handle].map((handle, index) =>
          <li key={`${handle}-${index}`} aria-current={index === inspection.ancestorPath.length ? 'page' : undefined}>
            <code>{handle}</code>
          </li>)}</ol>
      </nav>
      {instance && <p>{t('Linked component')}: <code>{instance.componentId}</code>
        {instance.override === undefined ? null : <> ({t('override')}: <code>{instance.override}</code>)</>}</p>}
    </header>
    {computed && <BoxModel computed={computed} t={t} />}
    <Declarations declarations={inspection.declarations} t={t} />
    <References tokens={inspection.tokens} t={t} />
    <Probable tokens={inspection.probableTokens} t={t} />
    <Colours inspection={inspection} formatColour={formatColour} t={t} />
  </section>;
}
