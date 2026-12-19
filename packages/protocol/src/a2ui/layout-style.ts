function flexAlignment(value: unknown): string | undefined {
  switch (value) {
    case 'start': return 'flex-start';
    case 'end': return 'flex-end';
    case 'center': return 'center';
    case 'stretch': return 'stretch';
    case 'spaceBetween': return 'space-between';
    case 'spaceAround': return 'space-around';
    case 'spaceEvenly': return 'space-evenly';
    default: return undefined;
  }
}

/** Map A2UI Row/Column alignment and distribution to CSS in both host renderers. */
export function a2uiLayoutStyle({ direction, align, justify }: {
  direction: 'row' | 'column'; align: unknown; justify: unknown;
}) {
  return {
    display: 'flex',
    flexDirection: direction,
    alignItems: flexAlignment(align),
    justifyContent: flexAlignment(justify),
  } as const;
}
