import { describe, expect, it } from 'vitest';
import {
  checkDeploymentUrl,
  DeployError,
  normalizeDeploymentUrl,
  safeDnsLabel,
  safeProjectLabel,
  waitForReachableDeploymentUrl,
} from '../index.js';

describe('@jini-ai/deploy barrel', () => {
  it('re-exports the full public surface from a single entry point', () => {
    expect(typeof safeProjectLabel).toBe('function');
    expect(typeof safeDnsLabel).toBe('function');
    expect(typeof normalizeDeploymentUrl).toBe('function');
    expect(typeof checkDeploymentUrl).toBe('function');
    expect(typeof waitForReachableDeploymentUrl).toBe('function');
    expect(DeployError).toBeInstanceOf(Function);
  });
});
