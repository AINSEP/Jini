import { describe, expect, it } from 'vitest';
import * as seo from '../index.js';

describe('@jini-ai/admin/seo public surface', () => {
  it('exports exactly these runtime names', () => {
    expect(Object.keys(seo).sort()).toEqual(['buildSeoSettingsPatch']);
  });
});
