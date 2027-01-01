declare const page: Readonly<{
  piece: 'slides';
  title: 'Slides';
  views: readonly ['list', 'editor', 'presenter', 'audience'];
}>;
export default page;

type Context = {
  invoke: (id: string, input: unknown) => Promise<unknown>;
  t: (message: string) => string;
  root: HTMLElement;
  signal: AbortSignal;
  route: { view: typeof page.views[number]; params?: Record<string, string> };
};
type Mount = { mount(context: Context): Promise<void | (() => void)> };
export declare function loadSlidesPage(): Promise<Mount>;
