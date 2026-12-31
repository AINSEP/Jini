import { expect, it, vi } from 'vitest';
import { createChromiumFixture } from '../chromium-fixture.js';

function setup() {
  const browser = { close: vi.fn(async () => {}) };
  const launch = vi.fn(async () => browser);
  let finish!: () => Promise<void>;
  const getBrowser = createChromiumFixture({
    chromium: { launch },
    afterAll: cleanup => { finish = cleanup; },
  });
  return { launch, browser, getBrowser, finish };
}

it('launches once, always muted, and closes even during a pending launch', async () => {
  const { launch, browser, getBrowser, finish } = setup();
  const first = getBrowser();
  const second = getBrowser();
  const done = finish();
  expect(await first).toBe(browser);
  expect(await second).toBe(browser);
  expect(launch).toHaveBeenCalledExactlyOnceWith({ args: ['--mute-audio'] });
  await done;
  await finish();
  expect(browser.close).toHaveBeenCalledOnce();
  await expect(getBrowser()).rejects.toThrow('closed');
});

it('does not start a browser just for cleanup', async () => {
  const { launch, finish } = setup();
  await finish();
  expect(launch).not.toHaveBeenCalled();
});
