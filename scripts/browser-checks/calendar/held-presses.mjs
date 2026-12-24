// Presses of an end button are not lost while an earlier one is being saved and drawn: a person holds
// the button or key a moment, and a button replaced between press and release is never clicked.
import { card, clockOf, day, expect, panelButton, run } from './harness.mjs';

const budget = { title: 'Budget', start: `${day}T10:00`, end: `${day}T14:00` };

async function openEvent(open, delay, by) {
  const calendar = await open({ events: [budget], delay });
  const { page } = calendar;
  await card(page, 'Budget').click();
  const later = panelButton(page, 'end-later');
  await later.scrollIntoViewIfNeeded();
  const box = await later.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  if (by !== 'mouse') await later.focus();
  const down = () => by === 'mouse' ? page.mouse.down() : page.keyboard.down(by);
  const up = () => by === 'mouse' ? page.mouse.up() : page.keyboard.up(by);
  // Presses once, holding for `held` milliseconds.
  const press = async (held) => {
    await down();
    await page.waitForTimeout(held);
    await up();
  };
  return { ...calendar, press };
}

async function saved({ page, writes, find }, presses, end, delay) {
  await page.waitForTimeout(presses * delay + 800);
  expect('saves', writes.length, presses);
  expect('end of the event', clockOf((await find('Budget')).end), end);
}

const cases = {};
for (const by of ['mouse', 'Enter', 'Space']) {
  for (const delay of [40, 300]) {
    cases[`five presses by ${by}, saves of ${delay} ms`] = async (open) => {
      const calendar = await openEvent(open, delay, by);
      for (let press = 0; press < 5; press += 1) {
        await calendar.press(80);
        await calendar.page.waitForTimeout(70);
      }
      await saved(calendar, 5, '16:30', delay);
    };
  }
  cases[`a save answers while ${by} is still held`] = async (open) => {
    const calendar = await openEvent(open, 300, by);
    await calendar.press(30);
    await calendar.page.waitForTimeout(50);
    await calendar.press(700);
    await saved(calendar, 2, '15:00', 300);
  };
}

await run(cases);
