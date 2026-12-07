import assert from 'node:assert/strict';

export async function visibleCard(browser, id) {
  const point = await browser.eval(`(() => {
    const node = document.querySelector('[data-screen-card="' + ${JSON.stringify(id)} + '"]');
    const rect = node?.getBoundingClientRect();
    if (!rect) return null;
    // Selection opens a style panel down the left edge. Stay on the visible card rather than the panel.
    return { x: rect.left + rect.width * 0.75, y: rect.top + rect.height * 0.6 };
  })()`);
  assert.ok(point, `Rendered sample card ${id} was not found.`);
  return point;
}

async function press(browser, point, modifiers = 0) {
  await browser.mouse({ type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1, modifiers });
}

async function release(browser, point, modifiers = 0) {
  await browser.mouse({ type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1, modifiers });
}

export async function click(browser, point, { shift = false } = {}) {
  const modifiers = shift ? 8 : 0;
  await press(browser, point, modifiers);
  await release(browser, point, modifiers);
}

export async function drag(browser, start, end) {
  await browser.mouse({ type: 'mouseMoved', ...start });
  await press(browser, start);
  for (let i = 1; i <= 8; i += 1) {
    const x = start.x + (end.x - start.x) * i / 8;
    const y = start.y + (end.y - start.y) * i / 8;
    await browser.mouse({ type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await release(browser, end);
}

export async function selectTool(browser, id) {
  const point = await browser.eval(`(() => {
    const input = document.querySelector('[data-testid="toolbar-' + ${JSON.stringify(id)} + '"]');
    const rect = input?.closest('label')?.getBoundingClientRect();
    if (!rect?.width) return null;
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  assert.ok(point, `The editable board does not show the ${id} tool.`);
  await click(browser, point);
}
