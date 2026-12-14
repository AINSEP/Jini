import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import * as core from '../../core.js';
import * as theme from '../index.js';
import { PLUGIN_UI_LAYERS, PLUGIN_UI_LAYER_ORDER } from '../../core/theme/plugin-layers.js';

const stylesheet = readFileSync(path.resolve(__dirname, '../../styles/plugin-layers.css'), 'utf8');

it('orders host element rules below plugin UI and host looks above it', () => {
  expect(PLUGIN_UI_LAYERS).toEqual(['host-base', 'jini-plugin', 'host-match', 'overrides', 'custom']);
  expect(PLUGIN_UI_LAYER_ORDER).toBe('@layer host-base, jini-plugin, host-match, overrides, custom;');
});

it('ships the same order as a stylesheet with no rules of its own', () => {
  const withoutComments = stylesheet.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  expect(withoutComments).toBe(PLUGIN_UI_LAYER_ORDER);
});

it('exposes the constants from the framework-free core and the theme entry', () => {
  expect(core.PLUGIN_UI_LAYER_ORDER).toBe(PLUGIN_UI_LAYER_ORDER);
  expect(theme.PLUGIN_UI_LAYER_ORDER).toBe(PLUGIN_UI_LAYER_ORDER);
  expect(core.PLUGIN_UI_LAYERS).toBe(PLUGIN_UI_LAYERS);
  expect(theme.PLUGIN_UI_LAYERS).toBe(PLUGIN_UI_LAYERS);
});
