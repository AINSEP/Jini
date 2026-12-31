declare const page: Readonly<{
  piece: 'spreadsheets';
  title: 'Spreadsheets';
  views: readonly ['list', 'editor'];
}>;
export default page;

type Context = {
  root: HTMLElement;
  signal: AbortSignal;
  route: { view: typeof page.views[number]; params?: Record<string, string> };
};
type Mount = { mount(context: Context): Promise<void | (() => void)> };

type Options = { locale?: string; readOnly?: boolean; t?: (message: string) => string };
export declare function mountOfficeSpreadsheets<OptionsIn extends object = object>(
  host: { root: HTMLElement; invoke: (id: string, input: unknown) => Promise<unknown>; page?: object },
  options?: OptionsIn & Options,
): {
  ready: Promise<[unknown, void | undefined]>;
  refresh(): Promise<unknown> | undefined;
  destroy(): void;
};
export declare function createSpreadsheetPageAdapter<OptionsIn extends object = object>(
  options?: OptionsIn & Options,
): Mount;
