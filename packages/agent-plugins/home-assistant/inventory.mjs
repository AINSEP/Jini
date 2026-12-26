const entityId = /^[a-z0-9_]+\.[a-z0-9_]+$/u;
const registryId = /^[\w.:-]{1,230}$/u;
const powerDomains = new Set(['light', 'switch', 'fan', 'climate', 'input_boolean']);

function index(rows, key) {
  if (!Array.isArray(rows)) throw new Error('The automation service returned invalid inventory.');
  return new Map(rows.filter(row => registryId.test(row?.[key] ?? '')).map(row => [row[key], row]));
}

function label(value, fallback) {
  return String(value ?? fallback).replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, ' ').trim().slice(0, 120);
}

export async function inventory(request) {
  const [areaRows, deviceRows, registryRows, stateRows] = await Promise.all([
    request('config/area_registry/list'), request('config/device_registry/list'),
    request('config/entity_registry/list'), request('get_states'),
  ]);
  const areas = index(areaRows, 'area_id');
  const devices = index(deviceRows, 'id');
  const entries = index(registryRows, 'entity_id');
  const states = index(stateRows, 'entity_id');
  const entities = [...new Set([...entries.keys(), ...states.keys()])].filter(id => entityId.test(id)).sort()
    .map(id => entityRecord(id, entries.get(id), states.get(id), devices, areas));
  return { areas, devices, entities };
}

function roomName(areas, areaId) {
  const area = areas.get(areaId);
  return area ? label(area.name, areaId) : null;
}

function entityRecord(id, entry = {}, reading, devices, areas) {
  const device = devices.get(entry.device_id) ?? {};
  const areaId = entry.area_id ?? device.area_id ?? null;
  const { attributes = {}, state = 'unknown' } = reading ?? {};
  return {
    id, entry, attributes, reading,
    name: label(entityName(entry, attributes), id),
    state: label(state, 'unknown'),
    domain: id.split('.')[0],
    deviceId: device.id ?? null,
    areaId, areaName: roomName(areas, areaId),
    disabled: Boolean(entry.disabled_by || device.disabled_by),
  };
}

function entityName(entry, attributes) {
  return entry.name ?? attributes.friendly_name ?? entry.original_name;
}

function isGroup(entry, attributes) {
  return entry.platform === 'group' || Array.isArray(attributes.entity_id) || Array.isArray(attributes.entity_ids);
}

export function isAutomation(domain) {
  return domain === 'scene' || domain === 'script';
}

// RegExp.test turns a missing id into the string "undefined", which would give every entity without a
// registry entry the same grant.
function registryName(entry, id) {
  return typeof entry.id === 'string' && registryId.test(entry.id) ? entry.id : id;
}

export function controlScope(entity) {
  if (!entity?.reading || entity.disabled) return undefined;
  const { id, domain, entry, deviceId, areaId, attributes } = entity;
  const resourceId = registryName(entry, id);
  if (isAutomation(domain)) return { resource: `entity:${resourceId}`, collection: null };
  // Arrays in the membership attributes identify groups. Never power groups with a single-device grant.
  if (!powerDomains.has(domain) || isGroup(entry, attributes)) return undefined;
  return { resource: deviceId ? `device:${deviceId}` : `entity:${resourceId}`, collection: areaId };
}

export function page(items, { offset = 0, limit = 8 }) {
  return { items: items.slice(offset, offset + limit), nextOffset: offset + limit < items.length ? offset + limit : null };
}

export const listAreas = ({ areas }, input) => page([...areas.values()].map(area => ({
  id: area.area_id, name: label(area.name, area.area_id),
})).sort((a, b) => a.name.localeCompare(b.name)), input);

export const listDevices = ({ areas, devices }, input) => page([...devices.values()]
  .filter(device => !input.area_id || device.area_id === input.area_id).map(device => ({
    id: device.id, name: label(device.name_by_user ?? device.name, device.id),
    areaId: device.area_id ?? null, areaName: roomName(areas, device.area_id), disabled: Boolean(device.disabled_by),
  })).sort((a, b) => a.name.localeCompare(b.name)), input);

function matching(entities, input) {
  const fields = { area_id: 'areaId', device_id: 'deviceId', domain: 'domain', entity_id: 'id', state: 'state' };
  return entities.filter(entity => Object.entries(fields).every(([argument, field]) => !input[argument] || entity[field] === input[argument]));
}

function entitySummary({ id, name, domain, deviceId, areaId, areaName, disabled }) {
  return { id, name, domain, deviceId, areaId, areaName, disabled };
}

export const listEntities = ({ entities }, input) => page(matching(entities, input).map(entitySummary), input);

export const getStates = ({ entities }, input) => page(matching(entities, input).filter(entity => entity.reading).map(entity => {
  const attributes = Object.fromEntries(['brightness', 'temperature', 'current_temperature', 'min_temp', 'max_temp']
    .filter(key => Number.isFinite(entity.attributes[key])).map(key => [key, entity.attributes[key]]));
  return {
    ...entitySummary(entity), ...attributes, state: entity.state,
    lastChanged: label(entity.reading.last_changed, ''), unit: label(entity.attributes.unit_of_measurement ?? entity.attributes.temperature_unit, ''),
  };
}), input);

function resourceOption(entity, id, { areas, devices }) {
  const automation = isAutomation(entity.domain);
  const optionLabel = automation ? `${entity.name} (can affect multiple devices)` : entity.name;
  const areaName = id.startsWith('device:')
    ? roomName(areas, devices.get(entity.deviceId)?.area_id) : entity.areaName;
  return {
    kind: 'resource', id, label: optionLabel, areaName,
    ...(automation ? { warning: 'may-affect-multiple-devices' } : {}),
  };
}

export function controlInventory({ areas, devices, entities }, { offset = 0 }) {
  const collections = listAreas({ areas }, { limit: areas.size }).items.map(({ id, name }) => ({ kind: 'collection', id, label: name }));
  const resources = new Map();
  for (const entity of entities) {
    const scope = controlScope(entity);
    if (scope && !resources.has(scope.resource)) {
      resources.set(scope.resource, resourceOption(entity, scope.resource, { areas, devices }));
    }
  }
  const { items, nextOffset } = page([...collections, ...resources.values()], { offset, limit: 16 });
  return { options: items, nextOffset };
}
