declare const page: Readonly<{
  piece: 'stickies';
  title: 'Stickies';
  views: readonly ['board', 'window'];
}>;
export default page;

type Context = {
  root: HTMLElement;
  signal: AbortSignal;
  route: { view: typeof page.views[number]; params?: Record<string, string> };
};
type Mount = { mount(context: Context): Promise<void | (() => void)> };

export declare function createStickiesPage<Hooks extends object = object>(
  hooks?: Hooks & {
    ui?: object;
    loadPage?: (input: { signal: AbortSignal }) => Promise<{
      mountStickies(props: { root: HTMLElement; ui: object }): void | (() => void);
    }>;
  },
): Mount;
