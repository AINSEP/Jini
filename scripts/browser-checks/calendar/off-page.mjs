// Alt and an arrow can move a card off the days on show: the focus goes to its date, and a further
// Alt+Left must not send the browser back to the page before. A headless browser has no such shortcut,
// so these read whether the calendar stopped the key's own action.
import { card, dateButton, day, expect, focused, run, statusOf } from './harness.mjs';

const at = (on) => ({ title: 'Budget', start: `${on}T12:00`, end: `${on}T13:00` });

async function openAt(open, options) {
  const calendar = await open(options);
  await calendar.page.evaluate(() => {
    window.stopped = [];
    addEventListener('keydown', (event) => {
      if (event.altKey && event.key.startsWith('Arrow')) window.stopped.push(event.defaultPrevented);
    });
  });
  return calendar;
}

// Whether the browser's own action was stopped for the last Alt and arrow.
const lastStopped = (page) => page.evaluate(() => window.stopped.at(-1));

function movedOff({ view, from, key, date }) {
  return async (open) => {
    const { page } = await openAt(open, { view, events: [at(from)] });
    await card(page, 'Budget', from).focus();
    await page.keyboard.press(`Alt+${key}`);
    await page.waitForTimeout(400);
    expect('focus after the move', await focused(page), `date ${from}`);
    expect('status', await statusOf(page), `Event moved to ${date}.`);
    await page.keyboard.press('Alt+ArrowLeft');
    expect('second Alt+Left stopped', await lastStopped(page), true);
  };
}

await run({
  'day view, moved to the next day': movedOff(
    { view: 'day', from: day, key: 'ArrowRight', date: 'Friday, December 25, 2026' },
  ),
  'week view, moved to the week before': movedOff(
    { view: 'week', from: '2026-12-20', key: 'ArrowLeft', date: 'Saturday, December 19, 2026' },
  ),
  'Alt+Left while a move is being saved': async (open) => {
    const { page, writes } = await openAt(open, { events: [at(day)], delay: 600 });
    await card(page, 'Budget').focus();
    await page.keyboard.press('Alt+ArrowLeft');
    await page.waitForTimeout(100);
    await page.keyboard.press('Alt+ArrowLeft');
    expect('second Alt+Left stopped', await lastStopped(page), true);
    await page.waitForTimeout(1200);
    expect('saves', writes.length, 1);
  },
  'a date reached without a move keeps the browser\'s Back': async (open) => {
    const { page } = await openAt(open, { events: [at(day)] });
    await dateButton(page).focus();
    await page.keyboard.press('Alt+ArrowLeft');
    expect('Alt+Left stopped', await lastStopped(page), false);
  },
});
