declare const page: Readonly<{
  piece: 'docs';
  title: 'Docs';
  views: readonly ['list', 'editor'];
}>;
export default page;

type Context = {
  root: HTMLElement;
  signal: AbortSignal;
  route: { view: typeof page.views[number]; params?: Record<string, string> };
};
type Mount = { mount(context: Context): Promise<void | (() => void)> };

export declare function createDocsPage<Hooks extends object = object>(
  hooks?: Hooks & {
    docs?: { open(target: Record<string, string>): Promise<unknown> };
    loadEditor?: (input: { signal: AbortSignal }) => Promise<unknown>;
  },
): Mount;
