import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approveAndApply, planControl } from '../controls.mjs';
import { controlInventory, getStates, inventory, listAreas } from '../inventory.mjs';

const input = { entity_id: 'light.desk', brightness_pct: 45 };

function fixture() {
  let area = 'office';
  const writes = [];
  return {
    writes,
    move() { area = 'hall'; },
    async request(type, payload) {
      switch (type) {
        case 'config/area_registry/list': return [{ area_id: 'office', name: 'Office' }, { area_id: 'hall', name: 'Hall' }];
        case 'config/device_registry/list': return [{ id: 'lamp', area_id: area }];
        case 'config/entity_registry/list': return [{ entity_id: 'light.desk', device_id: 'lamp' }];
        case 'get_states': return [
          { entity_id: 'light.desk', state: 'on', attributes: { brightness: 128, friendly_name: 'Desk' } },
          { entity_id: 'scene.evening', state: 'unknown', attributes: { friendly_name: 'Evening' } },
          { entity_id: 'light.group', state: 'on', attributes: { entity_id: ['light.desk'] } },
        ];
        case 'call_service': writes.push(payload); return {};
        default: assert.fail(`Unexpected request ${type}`);
      }
    },
  };
}

test('joins states with device rooms and paginates the sorted room inventory', async () => {
  const { request } = fixture();
  const snapshot = await inventory(request);
  assert.deepEqual(listAreas(snapshot, { limit: 1 }), { items: [{ id: 'hall', name: 'Hall' }], nextOffset: 1 });
  assert.deepEqual(getStates(snapshot, { area_id: 'office' }).items, [{
    id: 'light.desk', name: 'Desk', domain: 'light', disabled: false, deviceId: 'lamp', areaId: 'office', areaName: 'Office',
    brightness: 128, state: 'on', lastChanged: '', unit: '',
  }]);
});

test('checks approval before sending the exact single-device service call', async () => {
  const { request, writes } = fixture();
  const { review, service } = await planControl(request, 'set_brightness', input);
  assert.equal(review.collection, 'office');
  const result = await approveAndApply({
    request, name: 'set_brightness', input, fingerprint: review.fingerprint,
    approve: effect => {
      assert.deepEqual(effect, { review, service });
      assert.deepEqual(writes, []);
      return true;
    },
  });
  assert.deepEqual(result, { status: 'accepted', entityId: 'light.desk' });
  assert.deepEqual(writes, [{ domain: 'light', service: 'turn_on', target: { entity_id: 'light.desk' }, service_data: { brightness_pct: 45 } }]);
});

test('refuses group controls, declines denied approval, and rechecks a target that moves', async () => {
  const { request, writes, move } = fixture();
  await assert.rejects(planControl(request, 'turn_off', { entity_id: 'light.group' }), /supported individual/);
  const { review } = await planControl(request, 'set_brightness', input);
  const parameters = { request, name: 'set_brightness', input, fingerprint: review.fingerprint };
  assert.deepEqual(await approveAndApply({ ...parameters, approve: () => false }), { status: 'not_applied', reason: 'Approval was denied.' });
  assert.deepEqual(await approveAndApply({ ...parameters, approve: () => { move(); return true; } }),
    { status: 'not_applied', reason: 'Target changed after approval.' });
  assert.deepEqual(writes, []);
});

test('labels automation grants with their possible reach and names the room for device grants', async () => {
  const { request } = fixture();
  const snapshot = await inventory(async (method) => {
    const rows = await request(method);
    return method === 'get_states' ? [...rows, { entity_id: 'script.evening', state: 'off', attributes: { friendly_name: 'Evening' } }] : rows;
  });
  assert.deepEqual(controlInventory(snapshot, {}).options.find(option => option.id === 'entity:script.evening'),
    { kind: 'resource', id: 'entity:script.evening', label: 'Evening (can affect multiple devices)', areaName: null, warning: 'may-affect-multiple-devices' });
  assert.deepEqual(controlInventory(snapshot, {}).options.find(option => option.id === 'device:lamp'),
    { kind: 'resource', id: 'device:lamp', label: 'Desk', areaName: 'Office' });
});

test('a room override belongs to the entity and does not move the device grant', async () => {
  const { request } = fixture();
  const snapshot = await inventory(async method => method === 'config/entity_registry/list'
    ? [{ entity_id: 'light.desk', device_id: 'lamp', area_id: 'hall' }] : request(method));
  assert.equal(getStates(snapshot, { entity_id: 'light.desk' }).items[0].areaName, 'Hall');
  assert.equal(controlInventory(snapshot, {}).options.find(option => option.id === 'device:lamp').areaName, 'Office');
});

test('includes room names and marks grants that can affect several devices', async () => {
  const { request } = fixture();
  const options = controlInventory(await inventory(request), {}).options;
  assert.ok(options.some(option => option.id === 'device:lamp' && option.areaName === 'Office'));
  assert.deepEqual(options.find(option => option.id === 'entity:scene.evening'), {
    kind: 'resource', id: 'entity:scene.evening', label: 'Evening (can affect multiple devices)', areaName: null,
    warning: 'may-affect-multiple-devices',
  });
});
