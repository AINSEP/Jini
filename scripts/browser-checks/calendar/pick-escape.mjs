// Choosing hours, and Escape in the states of the page.
import { card, dateButton, day, expect, focused, panelButton, run } from './harness.mjs';

const budget = { title: 'Budget', start: `${day}T10:00`, end: `${day}T11:00` };
const panels = (page) => page.locator('.jini-calendar__panel').count();

async function openCalendar(open) {
  const { page } = await open({ events: [budget], height: 1100 });
  return page;
}

async function escaped(page, expected) {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  expect('open panels', await panels(page), 0);
  expect('focus after Escape', await focused(page), expected);
}

// Opens the event, presses these panel buttons, then Escape.
function escapeAfter(...actions) {
  return async (open) => {
    const page = await openCalendar(open);
    await card(page, 'Budget').click();
    for (const action of actions) await panelButton(page, action).click();
    await escaped(page, 'card Budget');
  };
}

// The middle of the top of an hour in a day's column.
async function hourSpot(page, on, hour) {
  const box = await page.locator(`[data-day="${on}"] [data-hour="${hour}"]`).boundingBox();
  return [box.x + box.width / 2, box.y + 6];
}

await run({
  'Escape on an open event': escapeAfter(),
  'Escape in the edit form': escapeAfter('edit'),
  'Escape on the delete question': escapeAfter('delete'),
  'Escape in a new event from a date': async (open) => {
    const page = await openCalendar(open);
    await dateButton(page).click();
    await escaped(page, `date ${day}`);
  },
  'Escape while the mouse is held on the panel': async (open) => {
    const page = await openCalendar(open);
    await card(page, 'Budget').click();
    await page.locator('.jini-calendar__panel h3').hover();
    await page.mouse.down();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    await page.mouse.up();
    await page.waitForTimeout(200);
    expect('open panels', await panels(page), 0);
    expect('focus after Escape', await focused(page), 'card Budget');
  },
  'Escape while Space is held on the panel': async (open) => {
    const page = await openCalendar(open);
    await card(page, 'Budget').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.down('Space');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    await page.keyboard.up('Space');
    await page.waitForTimeout(200);
    expect('open panels', await panels(page), 0);
    expect('focus after Escape', await focused(page), 'card Budget');
  },
  'Escape while choosing hours with the keyboard': async (open) => {
    const page = await openCalendar(open);
    await page.locator(`[data-day="${day}"] .jini-calendar__timed`).focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Escape');
    expect('boxes left', await page.locator('.jini-calendar__draft').count(), 0);
    expect('focus after Escape', await focused(page), `hours ${day}`);
  },
  'choosing hours into the next day keeps the hours in place': async (open) => {
    const page = await openCalendar(open);
    const grid = page.locator('.jini-calendar__grid');
    await grid.evaluate((element) => { element.scrollTop = 8 * element.querySelector('[data-hour]').offsetHeight; });
    const before = await grid.evaluate((element) => element.scrollTop);
    await page.mouse.move(...await hourSpot(page, day, 12));
    await page.mouse.down();
    await page.mouse.move(...await hourSpot(page, '2026-12-25', 13), { steps: 6 });
    expect('hours scroll position', await grid.evaluate((element) => element.scrollTop), before);
    await page.mouse.up();
    expect('start in the form', await page.locator('input[name="start"]').inputValue(), `${day}T12:00`);
    expect('end in the form', await page.locator('input[name="end"]').inputValue(), '2026-12-25T13:30');
  },
  // Sent as an event: a browser names the text node itself as the target of such a drag.
  'dragging selected text of the panel prints no error': async (open) => {
    const page = await openCalendar(open);
    await card(page, 'Budget').click();
    await page.locator('.jini-calendar__panel h3').evaluate((heading) => {
      heading.firstChild.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(100);
  },
});
