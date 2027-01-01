declare const page: Readonly<{
  piece: 'notes';
  title: 'Notes';
  views: readonly ['list', 'editor'];
}>;
export default page;

type Context = {
  root: HTMLElement;
  signal: AbortSignal;
  route: { view: typeof page.views[number]; params?: Record<string, string> };
};
type Mount = { mount(context: Context): Promise<void | (() => void)> };

export declare function createNotesPage<Hooks extends object = object>(
  hooks?: Hooks & {
    ui?: object;
    loadPage?: (input: { signal: AbortSignal }) => Promise<{
      mountNotes(props: { root: HTMLElement; ui: object }): void | (() => void);
    }>;
  },
): Mount;
