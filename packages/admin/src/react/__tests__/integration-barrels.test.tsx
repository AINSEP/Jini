import { expect, it } from 'vitest';
import * as browser from '../../browser/index.js';
import { createAdminShellNavigation } from '../../browser/shell-navigation.js';

it('exposes the same query-preserving navigation adapter through the browser entry', () => {
  expect(browser.createAdminShellNavigation).toBe(createAdminShellNavigation);
});
