declare const page: Readonly<{
  piece: 'export';
  title: 'Export';
  views: readonly ['export'];
}>;
export default page;

type Context = { root: HTMLElement };
export declare function createExportPage<Input extends Context = Context, Output = unknown>(
  options?: { mountControls?: (context: Input) => Output },
): { mount(context: Input): Output };
