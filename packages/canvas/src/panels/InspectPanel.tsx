import { Fragment, useEffect, useState } from 'react';
import type { CanvasScreenInspection } from '../contracts.js';
import type { DesignCommandInput } from '../schemas.js';

type InspectInput = DesignCommandInput<'design.screen.inspect'>;
const sides = ['top', 'right', 'bottom', 'left'] as const;
const bounds = ['x', 'y', 'width', 'height'] as const;
const layers = ['margin', 'border', 'padding'] as const;

export interface InspectPanelProps {
  readonly selection: (InspectInput & { readonly revision: number }) | null;
  readonly inspect: (input: InspectInput, options: { readonly signal: AbortSignal }) => Promise<CanvasScreenInspection>;
  readonly formatColour?: ((value: string, property: 'color' | 'background-color') => string) | undefined;
  readonly labels: {
    readonly title: string;
    readonly emptySelection: string;
    readonly pending: string;
    readonly failure: string;
    readonly retry: string;
    readonly ancestry: string;
    readonly incompleteAncestry: string;
    readonly authoredCss: string;
    readonly noDeclarations: string;
    readonly computedCss: string;
    readonly box: string;
    readonly measurementsUnavailable: string;
    readonly tokenReferences: string;
    readonly unresolvedToken: string;
    readonly tokenMatches: string;
    readonly component: string;
    readonly override: string;
    readonly emptyValue: string;
    readonly bounds: Readonly<Record<typeof bounds[number], string>>;
    readonly sides: Readonly<Record<typeof sides[number], string>>;
    readonly layers: Readonly<Record<typeof layers[number], string>>;
  };
}

type Labels = InspectPanelProps['labels'];
type ReadState = { readonly result: CanvasScreenInspection } | { readonly failed: true } | null;

function BoxModel({ computed, labels }: { computed: NonNullable<CanvasScreenInspection['computed']>; labels: Labels }) {
  return <>
    <h4>{labels.box}</h4>
    <dl>
      {bounds.map(name => <Fragment key={name}><dt>{labels.bounds[name]}</dt><dd>{computed.box[name]} px</dd></Fragment>)}
    </dl>
    {layers.map(layer => <dl key={layer}>
      {sides.map(side => {
        const property = layer === 'border' ? `border-${side}-width` : `${layer}-${side}`;
        // A bounded measurement may omit individual computed properties.
        if (!Object.hasOwn(computed.styles, property)) return null;
        return <Fragment key={side}>
          <dt>{labels.layers[layer]} · {labels.sides[side]}</dt><dd>{computed.styles[property]}</dd>
        </Fragment>;
      })}
    </dl>)}
  </>;
}

function Computed({ computed, labels, formatColour }: Pick<InspectPanelProps, 'labels' | 'formatColour'> & {
  computed: CanvasScreenInspection['computed'];
}) {
  if (!computed) return <p>{labels.measurementsUnavailable}</p>;
  return <>
    <BoxModel computed={computed} labels={labels} />
    <h4>{labels.computedCss}</h4>
    <dl>
      {Object.entries(computed.styles).map(([property, value]) => <Fragment key={property}>
        <dt>{property}</dt><dd>{
          formatColour && (property === 'color' || property === 'background-color')
            ? formatColour(value, property)
            : value
        }</dd>
      </Fragment>)}
    </dl>
  </>;
}

function ComponentDetails({ instance, labels }: { instance: CanvasScreenInspection['instance']; labels: Labels }) {
  if (!instance) return null;
  return <>
    <h4>{labels.component}</h4>
    <p>{instance.componentId}</p>
    <dl>
      {instance.override !== undefined && <><dt>{labels.override}</dt><dd>{instance.override || labels.emptyValue}</dd></>}
      {Object.entries(instance.props ?? {}).map(([name, value]) => <Fragment key={name}>
        <dt>{name}</dt><dd>{String(value) || labels.emptyValue}</dd>
      </Fragment>)}
    </dl>
  </>;
}

function InspectionDetails({ result, labels, formatColour }: Pick<InspectPanelProps, 'labels' | 'formatColour'> & {
  result: CanvasScreenInspection;
}) {
  return <>
    <h4>{labels.ancestry}</h4>
    <ol>{[...result.ancestors, result.handle].map((handle, index) => <li key={index}>{handle}</li>)}</ol>
    {!result.ancestryComplete && <p>{labels.incompleteAncestry}</p>}
    <h4>{labels.authoredCss}</h4>
    {result.declarations.length === 0 ? <p>{labels.noDeclarations}</p> : <ol>
      {result.declarations.map(({ property, value, important }, index) =>
        // Source order and duplicate declarations both matter.
        <li key={index}><code>{property}: {value}{important ? ' !important' : ''}</code></li>)}
    </ol>}
    <h4>{labels.tokenReferences}</h4>
    <ul>{result.references.map(({ property, name, value }, index) =>
      <li key={index}><code>{property} · {name}</code> · {value ?? labels.unresolvedToken}</li>)}</ul>
    <h4>{labels.tokenMatches}</h4>
    <ul>{result.matches.map(({ property, name, type, value }, index) =>
      <li key={index}><code>{property} · {name}</code> · {value} ({type})</li>)}</ul>
    <ComponentDetails instance={result.instance} labels={labels} />
    <Computed computed={result.computed} labels={labels} formatColour={formatColour} />
  </>;
}

function InspectionRead({ selection, inspect, labels, formatColour }: InspectPanelProps & {
  selection: NonNullable<InspectPanelProps['selection']>;
}) {
  const { boardId, screenId, handle, revision } = selection;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ReadState>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setState(null);
    async function read() {
      try {
        const result = await inspect({ boardId, screenId, handle }, { signal });
        // Hosts may ignore cancellation. Also reject a reply for another address or revision.
        if (signal.aborted) return;
        const matches = result.screenId === screenId && result.handle === handle && result.revision === revision;
        setState(matches ? { result } : { failed: true });
      } catch {
        // Unmounted requests must never publish errors. Use host copy for the visible failure.
        if (!signal.aborted) setState({ failed: true });
      }
    }
    void read();
    return () => controller.abort();
  }, [inspect, boardId, screenId, handle, revision, attempt]);

  if (!state) return <p role="status">{labels.pending}</p>;
  if ('failed' in state) return <>
    <p role="alert">{labels.failure}</p>
    <button type="button" onClick={() => setAttempt(value => value + 1)}>{labels.retry}</button>
  </>;
  return <InspectionDetails result={state.result} labels={labels} formatColour={formatColour} />;
}

/** Render read-only inspection for the host's current selection and board revision. */
export function InspectPanel(props: InspectPanelProps) {
  const { selection, labels } = props;
  return <section aria-label={labels.title} style={{ overflowWrap: 'anywhere' }}>
    <h3>{labels.title}</h3>
    {/* Remount immediately on a selection or revision change, before effect cleanup. */}
    {selection ? <InspectionRead
      key={JSON.stringify([selection.boardId, selection.screenId, selection.handle, selection.revision])}
      {...props} selection={selection}
    /> : <p>{labels.emptySelection}</p>}
  </section>;
}
