/** Keep source verbatim in the editable field because a later edit writes the whole value. */
export function prettifyHtml({ html }: { html: string }, _optional = {}): string {
  return html;
}
