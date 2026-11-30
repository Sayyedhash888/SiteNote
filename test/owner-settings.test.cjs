const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_OWNER_SETTINGS, loadOwnerSettings, saveOwnerSettings, applyOwnerPreset, resetOwnerSettings } = require('../public/owner-settings.js');
function storage(initial = null) {
  let value = initial;
  return { getItem: () => value, setItem: (_, next) => { value = next; } };
}
test('owner settings tolerate empty, corrupt, partial and unavailable storage', () => {
  for (const store of [storage(), storage('{'), undefined, { getItem() { throw Error('SecurityError'); } }]) assert.deepEqual(loadOwnerSettings(store), DEFAULT_OWNER_SETTINGS);
  assert.deepEqual(loadOwnerSettings(storage('{"compactCards":true}')), { ...DEFAULT_OWNER_SETTINGS, compactCards: true });
});
test('owner settings accept only known boolean patches', () => {
  const store = storage();
  assert.deepEqual(saveOwnerSettings(store, { compactCards: true, aiToolsEnabled: 'false', extra: true }), { ...DEFAULT_OWNER_SETTINGS, compactCards: true });
});
test('presets preserve independent preferences and reset restores defaults', () => {
  const store = storage();
  saveOwnerSettings(store, { compactCards: true, confirmDeleteNote: false });
  assert.deepEqual(applyOwnerPreset(store, 'human'), { aiToolsEnabled: false, showMcpControls: false, showAiDeliveryStatus: false, compactCards: true, confirmDeleteNote: false });
  assert.deepEqual(applyOwnerPreset(store, 'ai'), { ...DEFAULT_OWNER_SETTINGS, compactCards: true, confirmDeleteNote: false });
  assert.deepEqual(resetOwnerSettings(store), DEFAULT_OWNER_SETTINGS);
  assert.deepEqual(loadOwnerSettings(store), DEFAULT_OWNER_SETTINGS);
});
test('snapshot keys match only the requested room prefix', async () => {
  const { roomSnapshotKey } = await import('../public/snapshot-keys.mjs');
  assert.deepEqual(['room/a', 'room/b', 'room2/a', 'room', 'other/room/a', 42].filter(key => roomSnapshotKey(key, 'room')), ['room/a', 'room/b']);
  assert.equal(roomSnapshotKey('/a', ''), false);
});
