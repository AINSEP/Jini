import { runTeardownSteps, type TeardownStep } from '@jini-ai/core';
import type { PluginSdk } from '@jini-ai/core/contracts/plugin-sdk';
import {
  buildGlueCapabilityGate, dispatchGlueAttachment, resolveCallSiteDispatch, validateGlueManifest,
  type GlueCapabilityDelegate, type GlueManifest, type GlueVocabulary,
} from '@jini-ai/plugins/glue';
import {
  buildCapabilityScopedSdk, createPluginContributionCapture, type CapabilityScopedSdkCoreDeps,
  type PluginContributionRegistry, type PluginContributionsSnapshot, type PluginManifest, type PluginSdkBinding,
} from '@jini-ai/plugins/host';
import { satisfies } from 'semver';
import { resolveFeatureActivation, type ActiveFeatureRecord, type FeatureActivationInput } from './feature-activation.js';

type Defer = (undo: TeardownStep) => void;
type Activation = {
  moduleId: string;
  callSite: string;
  payload: Readonly<Record<string, unknown>>;
  feature: ActiveFeatureRecord;
  defer: Defer;
};

/** Host callbacks register cleanup with defer before changing host state, including before an await. */
export interface GlueAttachmentOptions {
  manifest: GlueManifest & Pick<PluginManifest, 'contributes'>;
  vocabulary: GlueVocabulary;
  activation: FeatureActivationInput;
  featureId: string;
  registry: PluginContributionRegistry;
  pluginSdkBinding: PluginSdkBinding;
  bind(input: { moduleId: string; defer: Defer }): {
    coreDeps: CapabilityScopedSdkCoreDeps;
    delegates: Readonly<Record<string, GlueCapabilityDelegate>>;
  };
  setup(input: { sdk: PluginSdk; capabilities: Readonly<Record<string, GlueCapabilityDelegate>>; defer: Defer }): void | Promise<void>;
  callSites: Readonly<Record<string, (input: Activation) => void | Promise<void>>>;
}

function validate(options: GlueAttachmentOptions) {
  const { manifest, vocabulary, activation, featureId } = options;
  const { errors } = validateGlueManifest({ manifest, vocabulary });
  if (errors.length) throw new Error(errors.map(error => error.code + ' ' + error.message).join('\n'));
  if (!satisfies(options.pluginSdkBinding.runtimeSdkVersion, manifest.sdkRange)) throw new Error('SDK_RANGE_UNSATISFIED');
  const feature = resolveFeatureActivation(activation).active.find(entry => entry.id === featureId);
  if (!feature) throw new Error('Inactive glue feature ' + featureId);
  const wiredCallSites = Object.keys(options.callSites);
  for (const { callSite } of manifest.attachments) {
    const status = resolveCallSiteDispatch({ callSite, wiredCallSites });
    if (!status.wired) throw new Error(status.code + ' ' + callSite);
  }
  return { feature, wiredCallSites };
}

function lifetime() {
  const steps: TeardownStep[] = [];
  let sealed = false;
  let closing: Promise<void> | undefined;
  const check = () => { if (sealed) throw new Error('Glue registration is sealed'); };
  const defer: Defer = undo => { check(); steps.push(undo); };
  return {
    check, defer,
    seal() { sealed = true; },
    detach() {
      sealed = true;
      closing ??= Promise.resolve().then(() => runTeardownSteps({ steps }));
      return closing;
    },
  };
}

type Lifetime = ReturnType<typeof lifetime>;

function delegatesFor(delegates: Readonly<Record<string, GlueCapabilityDelegate>>, check: () => void) {
  return Object.fromEntries(Object.entries(delegates).map(([key, delegate]) => [
    key, ((input, optional) => { check(); return delegate(input, optional); }) satisfies GlueCapabilityDelegate,
  ]));
}

async function captureSetup(options: GlueAttachmentOptions, owner: Lifetime) {
  const { manifest, pluginSdkBinding } = options;
  const moduleId = manifest.id;
  const { coreDeps, delegates } = options.bind({ moduleId, defer: owner.defer });
  const capture = createPluginContributionCapture({ manifest: {
    ...manifest, name: moduleId, engine: 1, tier: 'tier-3', hooks: [], fields: [], integrity: {},
  } });
  const capabilities = buildGlueCapabilityGate({
    moduleId, vocabulary: options.vocabulary.capabilities, capabilities: manifest.capabilities,
    coreDelegates: delegatesFor(delegates, owner.check),
  });
  const sdk = buildCapabilityScopedSdk({
    pluginId: moduleId, capabilities: manifest.capabilities, pluginSdkBinding,
    coreDeps: {
      getCurrentEntry: () => coreDeps.getCurrentEntry(),
      writeExtField: (field, value) => coreDeps.writeExtField(field, value),
      attachFilter(name, filter) { owner.check(); coreDeps.attachFilter(name, filter); },
      contributions: capture, providers: capture.providers,
    },
  });
  try {
    await options.setup({ sdk, capabilities, defer: owner.defer });
  } catch (error) {
    capture.seal({ sdk });
    throw error;
  }
  return capture.seal({ sdk });
}

// A replacement may fail while the previous generation is being detached.
// The registry owns live contributions. Only remember retirement while a snapshot is referenced.
const retired = new WeakSet<PluginContributionsSnapshot>();

function admit(registry: PluginContributionRegistry, contributions: PluginContributionsSnapshot, owner: Lifetime) {
  const { pluginId } = contributions;
  const current = () => registry.list({}).find(entry => entry.pluginId === pluginId);
  const previous = current();
  let committed = false;
  owner.defer(() => {
    retired.add(contributions);
    // An older handle must never detach a newer generation.
    if (current() !== contributions) return;
    if (!committed && previous && !retired.has(previous)) registry.replace({ contributions: previous });
    else registry.detach({ pluginId });
  });
  registry.replace({ contributions });
  return () => { committed = true; };
}

/** Attach a trusted in-process glue module using the host's contribution registry and feature policy.
 * Detach is idempotent. Setup and activation failures unwind in reverse acquisition order. */
export async function attachGlue(options: GlueAttachmentOptions): Promise<{ detach(): Promise<void> }> {
  const input = { ...options, manifest: structuredClone(options.manifest), callSites: { ...options.callSites } };
  const { feature, wiredCallSites } = validate(input);
  const owner = lifetime();
  try {
    const snapshot = await captureSetup(input, owner);
    const commit = admit(input.registry, snapshot, owner);
    for (const payload of input.manifest.attachments) {
      const result = dispatchGlueAttachment({
        moduleId: snapshot.pluginId, callSite: payload.callSite, payload, wiredCallSites,
        dispatch: args => input.callSites[args.callSite]!({ ...args, feature, defer: owner.defer }),
      });
      if (!result.wired) throw new Error(result.code);
      await result.result;
    }
    commit();
    owner.seal();
    return { detach: owner.detach };
  } catch (error) {
    try { await owner.detach(); }
    catch (cleanup) { throw new AggregateError([error, cleanup], 'Glue attachment and rollback failed', { cause: error }); }
    throw error;
  }
}
