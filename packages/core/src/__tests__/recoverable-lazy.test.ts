import { describe, expect, it, vi } from 'vitest';
import { createRecoverableLazy, type RecoverableLazyReact } from '../recoverable-lazy.js';

type Payload = () => Promise<{ default: (props: object) => unknown }>;

describe('createRecoverableLazy', () => {
  it('loads the view through the injected React and reads no browser when the import works', async () => {
    const payloads: Payload[] = [];
    const react: RecoverableLazyReact = {
      createElement: (type, props) => ({ type, props }),
      lazy: load => payloads.push(load as unknown as Payload) - 1,
      useState: initial => [initial(), () => {}],
    };
    const browser = vi.fn(() => ({}));
    const view = () => null;

    createRecoverableLazy({ react, browser })(async () => ({ default: view }), 'The view could not open.');
    const attempt = await payloads[0]!();

    expect(attempt.default({ viewProps: { id: 1 } })).toEqual({ type: view, props: { id: 1 } });
    expect(browser).not.toHaveBeenCalled();
  });

  it.each([
    ['Failed to fetch dynamically imported module: /view.js', 'Reload'],
    ['boom', 'Try again'],
  ])('offers recovery after "%s", with no browser available', async (message, label) => {
    const payloads: Payload[] = [];
    const react: RecoverableLazyReact = {
      createElement: (type, props, ...children) =>
        typeof type === 'function' ? type({ ...props }) : { type, props, children },
      lazy: load => payloads.push(load as unknown as Payload) - 1,
      useState: initial => [initial(), () => {}],
    };

    createRecoverableLazy({ react, browser: () => ({}) })(async () => { throw new Error(message); }, 'The view could not open.');
    const failure = await payloads[0]!();
    const retry = vi.fn();
    const tree = failure.default({ retry }) as { children: Array<{ props: { onClick: () => void }; children: unknown[] } | null> };
    const button = tree.children.at(-1)!;
    button.props.onClick();

    expect(tree.children.at(-2)!.children).toEqual([message]);
    expect(button.children).toEqual([label]);
    expect(retry).toHaveBeenCalledTimes(label === 'Try again' ? 1 : 0);
  });
});
