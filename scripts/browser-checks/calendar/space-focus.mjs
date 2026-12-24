// A panel button pressed with Space, with the key held a moment, leaves the focus where Enter would.
import { card, dateButton, day, expect, focused, panelButton, run } from './harness.mjs';

const budget = { title: 'Budget', start: `${day}T10:00`, end: `${day}T11:00` };
const daily = { ...budget, recurrence: { timing: { kind: 'daily', time: '10:00' }, timeZone: 'America/New_York' } };

// Each step is a panel button and where the focus must be once Space has pressed it.
function pressed({ event = budget, opener = (page) => card(page, 'Budget'), steps }) {
  return async (open) => {
    const { page } = await open({ events: [event], delay: 40 });
    await opener(page).focus();
    await page.keyboard.press('Enter');
    await page.locator('.jini-calendar__panel').waitFor();
    for (const [action, expected] of steps) {
      await panelButton(page, action).focus();
      await page.keyboard.down('Space');
      await page.waitForTimeout(120);
      await page.keyboard.up('Space');
      await page.waitForTimeout(400);
      expect(`focus after Space on ${action}`, await focused(page), expected);
    }
  };
}

await run({
  'Edit': pressed({ steps: [['edit', 'panel title']] }),
  'Close': pressed({ steps: [['cancel', 'card Budget']] }),
  'Edit, then Cancel': pressed({ steps: [['edit', 'panel title'], ['cancel', 'card Budget']] }),
  'Delete, then Cancel': pressed({ steps: [['delete', 'panel cancel'], ['cancel', 'card Budget']] }),
  'Delete, then confirm': pressed({ steps: [['delete', 'panel cancel'], ['confirm-delete', 'view list']] }),
  'Delete of a repeating event': pressed({ event: daily, steps: [['delete', 'panel occurrence']] }),
  'Delete of one occurrence': pressed({ event: daily, steps: [['delete', 'panel occurrence'], ['occurrence', 'panel cancel']] }),
  'New event, then Cancel': pressed({ opener: (page) => dateButton(page), steps: [['cancel', `date ${day}`]] }),
});
