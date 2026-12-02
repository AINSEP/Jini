import { describe, expect, it } from 'vitest';
import {
  hasMadeConsentDecision,
  nextStateForDeleteMyData,
  nextStateForTelemetryPatch,
} from '../../../features/privacy/rules.js';
import type { PrivacyConsentState } from '../../../features/privacy/types.js';

const NOW = 1_700_000_000_000;
const fixedId = () => 'fixed-id';

function baseState(overrides: Partial<PrivacyConsentState> = {}): PrivacyConsentState {
  return {
    telemetry: {},
    installationId: null,
    privacyDecisionAt: null,
    ...overrides,
  };
}

describe('hasMadeConsentDecision', () => {
  it('is false before any decision', () => {
    expect(hasMadeConsentDecision({ privacyDecisionAt: null })).toBe(false);
  });

  it('is true once a decision timestamp exists', () => {
    expect(hasMadeConsentDecision({ privacyDecisionAt: NOW })).toBe(true);
  });
});

describe('nextStateForTelemetryPatch', () => {
  it('generates a fresh installation id on first opt-in', () => {
    const next = nextStateForTelemetryPatch({ state: baseState(), patch: { metrics: true }, now: NOW }, { newInstallationId: fixedId });
    expect(next.installationId).toBe('fixed-id');
    expect(next.privacyDecisionAt).toBe(NOW);
    expect(next.telemetry).toEqual({ metrics: true });
  });

  it('keeps the existing installation id when already opted in', () => {
    const state = baseState({ telemetry: { metrics: true }, installationId: 'existing-id' });
    const next = nextStateForTelemetryPatch({ state, patch: { content: true }, now: NOW }, { newInstallationId: fixedId });
    expect(next.installationId).toBe('existing-id');
  });

  it('clears the installation id once every category is off', () => {
    const state = baseState({ telemetry: { metrics: true, content: true }, installationId: 'existing-id' });
    const next = nextStateForTelemetryPatch({ state, patch: { metrics: false, content: false }, now: NOW }, { newInstallationId: fixedId });
    expect(next.installationId).toBeNull();
  });
});

describe('nextStateForDeleteMyData', () => {
  it('rotates the installation id and turns both categories off', () => {
    const state = baseState({ telemetry: { metrics: true, content: true }, installationId: 'existing-id' });
    const next = nextStateForDeleteMyData({ state, now: NOW }, { newInstallationId: fixedId });
    expect(next.installationId).toBe('fixed-id');
    expect(next.telemetry).toEqual({ metrics: false, content: false });
  });

  it('preserves an already-made decision timestamp instead of overwriting it', () => {
    const state = baseState({ privacyDecisionAt: 1 });
    const next = nextStateForDeleteMyData({ state, now: NOW }, { newInstallationId: fixedId });
    expect(next.privacyDecisionAt).toBe(1);
  });

  it('sets a decision timestamp if one did not exist yet', () => {
    const state = baseState({ privacyDecisionAt: null });
    const next = nextStateForDeleteMyData({ state, now: NOW }, { newInstallationId: fixedId });
    expect(next.privacyDecisionAt).toBe(NOW);
  });
});
