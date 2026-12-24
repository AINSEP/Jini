// In a low window, closing a panel returns to a control that the page has been scrolled past: it must
// come back onto the screen, and the hours must stay where they were.
import { card, dateButton, day, expect, focused, run } from './harness.mjs';

const trip = { title: 'Trip', start: '2026-12-22', end: '2026-12-26' };
const openers = {
  'a date': { locate: (page) => dateButton(page), focus: `date ${day}` },
  'an all-day card': { locate: (page) => card(page, 'Trip'), focus: 'card Trip' },
};
const closings = {
  Escape: (page) => page.keyboard.press('Escape'),
  Cancel: async (page) => {
    const cancel = page.locator('.jini-calendar__panel [data-action="cancel"]');
    await cancel.evaluate((button) => button.focus({ preventScroll: true }));
    await page.keyboard.press('Enter');
  },
};

// The share of the focused control's height that shows, in the window and in every box around it.
const shown = (page) => page.evaluate(() => {
  const element = document.activeElement;
  const box = element.getBoundingClientRect();
  let top = Math.max(box.top, 0);
  let bottom = Math.min(box.bottom, innerHeight);
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (!/auto|scroll|hidden/.test(getComputedStyle(parent).overflowY)) continue;
    const clip = parent.getBoundingClientRect();
    top = Math.max(top, clip.top);
    bottom = Math.min(bottom, clip.bottom);
  }
  return Math.max(0, bottom - top) / box.height;
});

function returns({ view, height, opener, close }) {
  return async (open) => {
    const { page } = await open({ events: [trip], view, height });
    const grid = page.locator('.jini-calendar__grid');
    const hours = () => grid.evaluate((element) => element.scrollTop);
    await grid.evaluate((element) => { element.scrollTop = 9 * element.querySelector('[data-hour]').offsetHeight; });
    await opener.locate(page).click();
    await page.locator('.jini-calendar__panel').waitFor();
    const before = await hours();
    // Scroll the page until the control that opened the panel is above the window.
    await opener.locate(page).evaluate((control) => scrollTo(0, scrollY + control.getBoundingClientRect().bottom + 40));
    await closings[close](page);
    await page.waitForTimeout(200);
    expect('focus', await focused(page), opener.focus);
    const share = await shown(page);
    if (share < 0.9) throw new Error(`the focused control is off the screen: ${Math.round(share * 100)}% shows`);
    expect('hours scroll position', await hours(), before);
  };
}

const cases = {};
for (const view of ['week', 'day']) {
  for (const height of [420, 560]) {
    for (const [from, opener] of Object.entries(openers)) {
      for (const close of Object.keys(closings)) {
        cases[`${view} at ${height} px, opened from ${from}, closed with ${close}`] = returns({ view, height, opener, close });
      }
    }
  }
}

await run(cases);
