// Clicks on one spot, quickly or slowly, never delete: the second click of a pair must not confirm the
// question the first one asked.
import { card, day, expect, panelButton, run } from './harness.mjs';

const standUp = { title: 'Stand-up', start: `${day}T10:00`, end: `${day}T10:45` };
const daily = { ...standUp, recurrence: { timing: { kind: 'daily', time: '10:00' }, timeZone: 'America/New_York' } };
// Each names the button that is clicked repeatedly, after any that lead to it.
const kinds = {
  'a single event': { event: standUp, lead: [], twice: 'delete' },
  'one occurrence': { event: daily, lead: ['delete'], twice: 'occurrence' },
  'the whole series': { event: daily, lead: ['delete'], twice: 'series' },
};

async function openEvent(open, { view, event, width }) {
  const calendar = await open({ view, width, events: [event] });
  await card(calendar.page, 'Stand-up').click();
  return calendar;
}

// Clicks `count` times on one spot, `gap` milliseconds apart. Within the system's double-click time
// the clicks are counted as one gesture, as a real mouse reports them.
async function clicks(page, button, { count, gap }) {
  await button.scrollIntoViewIfNeeded();
  const box = await button.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let click = 1; click <= count; click += 1) {
    const clickCount = gap < 500 ? click : 1;
    if (click > 1) await page.waitForTimeout(gap - 40);
    await page.mouse.down({ clickCount });
    await page.waitForTimeout(40);
    await page.mouse.up({ clickCount });
  }
  await page.waitForTimeout(200);
}

function keeps({ view, kind, width, count, gap }) {
  return async (open) => {
    const { event, lead, twice } = kinds[kind];
    const { page, writes } = await openEvent(open, { view, event, width });
    for (const action of lead) await panelButton(page, action).click();
    await clicks(page, panelButton(page, twice), { count, gap });
    expect('deletes', writes.length, 0);
  };
}

const cases = {};
// What comes up under the pointer depends on the window's width, and earlier faults each showed at
// one width only.
for (const width of [880, 1280]) {
  for (const view of ['week', 'month', 'list']) {
    for (const kind of Object.keys(kinds)) {
      for (const gap of [100, 450, 700]) {
        cases[`${view} at ${width} px, ${kind}, two clicks ${gap} ms apart`] = keeps({ view, kind, width, count: 2, gap });
      }
    }
  }
}
cases['week, a single event, three quick clicks'] = keeps({ view: 'week', kind: 'a single event', width: 1280, count: 3, gap: 100 });
// So that the cases above cannot pass because nothing deletes at all.
cases['a deliberate click on the question deletes once'] = async (open) => {
  const { page, writes } = await openEvent(open, { view: 'week', event: standUp });
  await panelButton(page, 'delete').click();
  await page.waitForTimeout(700);
  await panelButton(page, 'confirm-delete').click();
  await page.waitForTimeout(200);
  expect('deletes', writes.length, 1);
};

await run(cases);
