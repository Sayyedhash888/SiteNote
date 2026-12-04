// User-owned custom Book Groups (Sections) beside built-in Zephyr and Slate.
// Capped at MAX_CUSTOM_GROUPS = 4.

export const MAX_CUSTOM_GROUPS = 4;
const GROUPS_KEY = 'sitenote_groups';
const ASSIGNMENTS_KEY = 'sitenote_notebook_groups';
const LOCAL_NB_PREFIX = 'sitenote.local-notebook:';
const RESERVED_NAMES = new Set(['all', 'zephyr', 'slate', 'archived', 'mcp', 'ui audit']);

function notifyGroupsChanged() {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('sitenote:groups-changed'));
    }
  } catch {}
}

export function loadGroups() {
  try {
    const raw = localStorage.getItem(GROUPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const clean = [];
    const seenIds = new Set();
    const seenNames = new Set();
    for (const item of parsed) {
      const id = typeof item?.id === 'string' ? item.id.trim() : '';
      const name = typeof item?.name === 'string' ? item.name.replace(/\s+/g, ' ').trim().slice(0, 24) : '';
      if (!id || !name || seenIds.has(id) || seenNames.has(name.toLowerCase())) continue;
      if (RESERVED_NAMES.has(name.toLowerCase())) continue;
      seenIds.add(id);
      seenNames.add(name.toLowerCase());
      clean.push({ id, name });
      if (clean.length >= MAX_CUSTOM_GROUPS) break;
    }
    return clean;
  } catch {
    return [];
  }
}

function saveGroups(groups) {
  try {
    localStorage.setItem(GROUPS_KEY, JSON.stringify(groups.slice(0, MAX_CUSTOM_GROUPS)));
  } catch {}
}

export function loadGroupAssignments() {
  try {
    const raw = localStorage.getItem(ASSIGNMENTS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveGroupAssignments(map) {
  try {
    localStorage.setItem(ASSIGNMENTS_KEY, JSON.stringify(map));
  } catch {}
}

export function createGroup(rawName) {
  const name = String(rawName || '').replace(/\s+/g, ' ').trim().slice(0, 24);
  if (!name) throw Error('Enter a group name.');
  if (RESERVED_NAMES.has(name.toLowerCase())) throw Error('Choose a distinct section name.');
  const groups = loadGroups();
  if (groups.length >= MAX_CUSTOM_GROUPS) {
    throw Error(`Maximum ${MAX_CUSTOM_GROUPS} custom groups reached.`);
  }
  if (groups.some(g => g.name.toLowerCase() === name.toLowerCase())) {
    throw Error('A group with this name already exists.');
  }
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'group';
  const suffix = Math.random().toString(36).slice(2, 6);
  const group = { id: `grp_${slug}_${suffix}`, name };
  const next = [...groups, group];
  saveGroups(next);
  notifyGroupsChanged();
  return { group, groups: next };
}

export function deleteGroup(groupId) {
  const targetId = String(groupId || '').trim();
  const next = loadGroups().filter(g => g.id !== targetId);
  saveGroups(next);

  const assignments = loadGroupAssignments();
  let changedMap = false;
  for (const [nbId, gid] of Object.entries(assignments)) {
    if (gid === targetId) {
      delete assignments[nbId];
      changedMap = true;
    }
  }
  if (changedMap) saveGroupAssignments(assignments);

  // Unassign matching local-notebook records without deleting the notebooks
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(LOCAL_NB_PREFIX)) continue;
      const row = JSON.parse(localStorage.getItem(k));
      if (row && row.groupId === targetId) {
        row.groupId = null;
        localStorage.setItem(k, JSON.stringify(row));
      }
    }
  } catch {}

  notifyGroupsChanged();
  return next;
}

export function getNotebookGroupId(row, groups = loadGroups()) {
  const id = String(row?.notebook_id || row?.owner_key || row?.id || '');
  const candidate = row?.groupId || (id ? loadGroupAssignments()[id] : null) || null;
  if (!candidate) return null;
  return groups.some(g => g.id === candidate) ? candidate : null;
}

export function groupNameById(groupId, groups = loadGroups()) {
  if (!groupId) return '';
  return groups.find(g => g.id === groupId)?.name || '';
}

export function assignNotebookGroup(notebookId, groupId) {
  const cleanNbId = String(notebookId || '').trim();
  if (!cleanNbId) return null;
  const groups = loadGroups();
  const cleanGroupId = groupId && groups.some(g => g.id === groupId) ? groupId : null;

  const assignments = loadGroupAssignments();
  if (cleanGroupId) assignments[cleanNbId] = cleanGroupId;
  else delete assignments[cleanNbId];
  saveGroupAssignments(assignments);

  try {
    const raw = localStorage.getItem(LOCAL_NB_PREFIX + cleanNbId);
    if (raw) {
      const row = JSON.parse(raw);
      if (row && typeof row === 'object') {
        row.groupId = cleanGroupId;
        localStorage.setItem(LOCAL_NB_PREFIX + cleanNbId, JSON.stringify(row));
      }
    }
  } catch {}

  notifyGroupsChanged();
  return cleanGroupId;
}
