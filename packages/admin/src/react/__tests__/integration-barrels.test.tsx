import { expect, it } from 'vitest';
import * as react from '../index.js';
import * as shell from '../shell/index.js';
import * as browser from '../../browser/index.js';
import { createAdminShellNavigation } from '../../browser/shell-navigation.js';

it('exposes the shell APIs through the existing React entry', () => {
  expect(react.AdminShell).toBe(shell.AdminShell);
  expect(react.resolveAdminShellModel).toBe(shell.resolveAdminShellModel);
  expect(react.useAdminShellSession).toBe(shell.useAdminShellSession);
});

it('exposes the same query-preserving navigation adapter through the browser entry', () => {
  expect(browser.createAdminShellNavigation).toBe(createAdminShellNavigation);
});
