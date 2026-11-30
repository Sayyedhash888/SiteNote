const DEFAULT_OWNER_SETTINGS = Object.freeze({ aiToolsEnabled: true, showMcpControls: true, showAiDeliveryStatus: true, compactCards: false, confirmDeleteNote: true });
const OWNER_PRESETS = Object.freeze({ human: { aiToolsEnabled: false, showMcpControls: false, showAiDeliveryStatus: false }, ai: { aiToolsEnabled: true, showMcpControls: true, showAiDeliveryStatus: true } });
const OWNER_SETTINGS_KEY = 'sitenote.ownerSettings.v1';
function normalizeOwnerSettings(value) {
  const result = { ...DEFAULT_OWNER_SETTINGS };
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of Object.keys(result)) if (typeof value[key] === 'boolean') result[key] = value[key];
  }
  return result;
}
function loadOwnerSettings(storage) {
  try { return normalizeOwnerSettings(JSON.parse(storage.getItem(OWNER_SETTINGS_KEY))); }
  catch { return { ...DEFAULT_OWNER_SETTINGS }; }
}
function saveOwnerSettings(storage, patch) {
  const current = loadOwnerSettings(storage);
  if (patch && typeof patch === 'object') {
    for (const key of Object.keys(current)) if (typeof patch[key] === 'boolean') current[key] = patch[key];
  }
  try { storage.setItem(OWNER_SETTINGS_KEY, JSON.stringify(current)); } catch {}
  return current;
}
function applyOwnerPreset(storage, presetName) { return saveOwnerSettings(storage, OWNER_PRESETS[presetName]); }
function resetOwnerSettings(storage) {
  try { storage.setItem(OWNER_SETTINGS_KEY, JSON.stringify(DEFAULT_OWNER_SETTINGS)); } catch {}
  return { ...DEFAULT_OWNER_SETTINGS };
}
if (typeof module !== 'undefined') module.exports = { DEFAULT_OWNER_SETTINGS, OWNER_PRESETS, loadOwnerSettings, saveOwnerSettings, applyOwnerPreset, resetOwnerSettings };
