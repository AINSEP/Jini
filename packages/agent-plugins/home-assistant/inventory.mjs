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
    .map(id => entityRecord(id, entries.get(id), states.get(id), devices));
  return { areas, devices, entities };
}

function entityRecord(id, entry = {}, reading, devices) {
  const device = devices.get(entry.device_id) ?? {};
  const { attributes = {}, state = 'unknown' } = reading ?? {};
  return {
    id, entry, attributes, reading,
    name: label(entityName(entry, attributes), id),
    state: label(state, 'unknown'),
    domain: id.split('.')[0],
    deviceId: device.id ?? null,
    areaId: entry.area_id ?? device.area_id ?? null,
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

export function controlScope(entity) {
  if (!entity?.reading || entity.disabled) return undefined;
  const { id, domain, entry, deviceId, areaId, attributes } = entity;
  const resourceId = typeof entry.id === 'string' && registryId.test(entry.id) ? entry.id : id;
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

function areaName(areas, areaId) {
  const area = areas.get(areaId);
  return area ? label(area.name, areaId) : null;
}

export const listDevices = ({ devices, areas }, input) => page([...devices.values()]
  .filter(device => !input.area_id || device.area_id === input.area_id).map(device => ({
    id: device.id, name: label(device.name_by_user ?? device.name, device.id),
    areaId: device.area_id ?? null, areaName: areaName(areas, device.area_id), disabled: Boolean(device.disabled_by),
  })).sort((a, b) => a.name.localeCompare(b.name)), input);

function matching(entities, input) {
  const fields = { area_id: 'areaId', device_id: 'deviceId', domain: 'domain', entity_id: 'id', state: 'state' };
  return entities.filter(entity => Object.entries(fields).every(([argument, field]) => !input[argument] || entity[field] === input[argument]));
}

function entitySummary({ id, name, domain, deviceId, areaId, disabled }, areas) {
  return { id, name, domain, deviceId, areaId, areaName: areaName(areas, areaId), disabled };
}

export const listEntities = ({ entities, areas }, input) => page(matching(entities, input).map(entity => entitySummary(entity, areas)), input);

export const getStates = ({ entities, areas }, input) => page(matching(entities, input).filter(entity => entity.reading).map(entity => {
  const attributes = Object.fromEntries(['brightness', 'temperature', 'current_temperature', 'min_temp', 'max_temp']
    .filter(key => Number.isFinite(entity.attributes[key])).map(key => [key, entity.attributes[key]]));
  return {
    ...entitySummary(entity, areas), ...attributes, state: entity.state,
    lastChanged: label(entity.reading.last_changed, ''), unit: label(entity.attributes.unit_of_measurement ?? entity.attributes.temperature_unit, ''),
  };
}), input);

export function controlInventory({ areas, entities }, { offset = 0 }) {
  const collections = listAreas({ areas }, { limit: areas.size }).items.map(({ id, name }) => ({ kind: 'collection', id, label: name }));
  const resources = new Map();
  for (const entity of entities) {
    const scope = controlScope(entity);
    if (scope && !resources.has(scope.resource)) {
      resources.set(scope.resource, {
        kind: 'resource', id: scope.resource, label: entity.name, areaName: areaName(areas, entity.areaId),
        ...(isAutomation(entity.domain) ? { warning: 'may-affect-multiple-devices' } : {}),
      });
    }
  }
  const { items, nextOffset } = page([...collections, ...resources.values()], { offset, limit: 16 });
  return { options: items, nextOffset };
}
