import { createHash } from 'node:crypto';
import { controlScope, inventory, isAutomation } from './inventory.mjs';

export const actions = {
  turn_on: { label: 'Turn on', service: 'turn_on' },
  turn_off: { label: 'Turn off', service: 'turn_off' },
  set_brightness: { label: 'Set brightness', service: 'turn_on', domain: 'light' },
  set_temperature: { label: 'Set target temperature', service: 'set_temperature', domain: 'climate' },
  run_scene: { label: 'Run scene', service: 'turn_on', domain: 'scene' },
  run_script: { label: 'Run script', service: 'turn_on', domain: 'script' },
};

function supportsSingleTarget(state, features) {
  return state !== 'heat_cool' && Number.isInteger(features) && (features & 1) !== 0;
}

async function temperatureValue(request, entity, { temperature, unit }) {
  const { attributes, state } = entity;
  // Multi-target HVAC modes need a different service contract.
  if (!supportsSingleTarget(state, attributes.supported_features)) {
    throw new Error('Select a thermostat mode that supports a single target.');
  }
  const nativeUnit = attributes.temperature_unit ?? (await request('get_config'))?.unit_system?.temperature;
  if (nativeUnit !== `°${unit}`) throw new Error('Use the thermostat’s configured temperature unit.');
  const { min_temp: min, max_temp: max } = attributes;
  if (!Number.isFinite(min) || !Number.isFinite(max) || temperature < min || temperature > max) {
    throw new Error('Choose a temperature within the thermostat’s reported range.');
  }
  return { temperature };
}

function checkTarget(entity, action) {
  const scope = controlScope(entity);
  if (!scope || (action.domain ? entity.domain !== action.domain : isAutomation(entity.domain))) {
    throw new Error('Choose a supported individual control target.');
  }
  if (!isAutomation(entity.domain) && ['unknown', 'unavailable'].includes(entity.state)) {
    throw new Error('The target state is unavailable.');
  }
  return scope;
}

export async function planControl(request, name, input) {
  const action = Object.hasOwn(actions, name) && actions[name];
  if (!action) throw new Error('Unknown automation control.');
  const snapshot = await inventory(request);
  const entity = snapshot.entities.find(row => row.id === input.entity_id);
  const scope = checkTarget(entity, action);
  const data = name === 'set_temperature' ? await temperatureValue(request, entity, input)
    : name === 'set_brightness' ? { brightness_pct: input.brightness_pct } : {};
  const service = {
    domain: entity.domain, service: action.service,
    target: { entity_id: entity.id }, service_data: data,
  };
  const fingerprint = createHash('sha256').update(JSON.stringify([service, scope, entity.entry?.id, input.unit])).digest('hex');
  return { service, review: { ...scope, target: entity.id, name: entity.name, action: action.label, fingerprint } };
}

export async function approveAndApply({ request, name, input, fingerprint, approve }) {
  const planned = await planControl(request, name, input);
  if (planned.review.fingerprint !== fingerprint) return { status: 'not_applied', reason: 'Target changed before approval.' };
  // Approval comes from the host, with the resolved target and service parameters.
  const accepted = await approve({ review: planned.review, service: planned.service });
  if (accepted !== true) return { status: 'not_applied', reason: 'Approval was denied.' };
  const current = await planControl(request, name, input);
  if (current.review.fingerprint !== fingerprint) return { status: 'not_applied', reason: 'Target changed after approval.' };
  try {
    await request('call_service', current.service);
    return { status: 'accepted', entityId: current.review.target };
  } catch (error) {
    // A transport failure can happen after the action ran. In either case never retry automatically.
    return { status: error?.code === 'SERVICE_REJECTED' ? 'failed' : 'unknown', entityId: current.review.target };
  }
}
