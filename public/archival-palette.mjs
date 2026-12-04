// Shared archival color palette synced across `/` Orbit Entrance and `/workspace` 3D Shelf.
// Strictly NO orange hues.

export const ARCHIVAL_PALETTE = [
  {
    name: 'Cobalt',
    cover: '#1F3FB0',
    spine: '#163191',
    text: '#F4F2ED',
    muted: 'rgba(244,242,237,.78)',
    line: 'rgba(244,242,237,.28)',
    badge: 'rgba(244,242,237,.65)',
    accent: '#F5E72D',
    endBg: '#EDEBE6',
    endInk: '#141414'
  },
  {
    name: 'Deep Ink',
    cover: '#141414',
    spine: '#0A0A0A',
    text: '#F4F2ED',
    muted: 'rgba(244,242,237,.74)',
    line: 'rgba(244,242,237,.24)',
    badge: 'rgba(244,242,237,.5)',
    accent: '#1F3FB0',
    endBg: '#C9B8EE',
    endInk: '#141414'
  },
  {
    name: 'Forest Green',
    cover: '#1F4A3A',
    spine: '#163629',
    text: '#EFE6D4',
    muted: 'rgba(239,230,212,.78)',
    line: 'rgba(239,230,212,.26)',
    badge: 'rgba(239,230,212,.55)',
    accent: '#F5E72D',
    endBg: '#EDEBE6',
    endInk: '#141414'
  },
  {
    name: 'Muted Lavender',
    cover: '#C9B8EE',
    spine: '#A995D8',
    text: '#141414',
    muted: 'rgba(20,20,20,.68)',
    line: 'rgba(20,20,20,.22)',
    badge: 'rgba(20,20,20,.65)',
    accent: '#141414',
    endBg: '#EDEBE6',
    endInk: '#141414'
  },
  {
    name: 'Warm Cream',
    cover: '#ECEBE6',
    spine: '#D8D5CC',
    text: '#141414',
    muted: '#6D6A63',
    line: 'rgba(20,20,20,.2)',
    badge: 'rgba(20,20,20,.8)',
    accent: '#1F3FB0',
    endBg: '#1F3FB0',
    endInk: '#F4F2ED'
  },
  {
    name: 'Slate Grey',
    cover: '#B9B7B2',
    spine: '#96948E',
    text: '#141414',
    muted: 'rgba(20,20,20,.74)',
    line: 'rgba(20,20,20,.24)',
    badge: 'rgba(20,20,20,.75)',
    accent: '#1F3FB0',
    endBg: '#1F4A3A',
    endInk: '#EFE6D4'
  },
  {
    name: 'Pale Butter',
    cover: '#F5E72D',
    spine: '#D6C61B',
    text: '#141414',
    muted: 'rgba(20,20,20,.74)',
    line: 'rgba(20,20,20,.24)',
    badge: 'rgba(20,20,20,.8)',
    accent: '#141414',
    endBg: '#EDEBE6',
    endInk: '#141414'
  },
  {
    name: 'Deep Plum',
    cover: '#5B2333',
    spine: '#421724',
    text: '#F4F2ED',
    muted: 'rgba(244,242,237,.74)',
    line: 'rgba(244,242,237,.26)',
    badge: 'rgba(244,242,237,.55)',
    accent: '#C9B8EE',
    endBg: '#EDEBE6',
    endInk: '#141414'
  }
];

export function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function notebookPaletteIndex(row, fallbackIndex = 0) {
  if (Number.isInteger(row?.paletteIndex) && row.paletteIndex >= 0) {
    return row.paletteIndex % ARCHIVAL_PALETTE.length;
  }
  const key = String(row?.notebook_id || row?.owner_key || row?.id || fallbackIndex) + ':' + (row?.project_name || row?.title || '');
  return hashString(key) % ARCHIVAL_PALETTE.length;
}

export function notebookPalette(row, fallbackIndex = 0) {
  return ARCHIVAL_PALETTE[notebookPaletteIndex(row, fallbackIndex)];
}
