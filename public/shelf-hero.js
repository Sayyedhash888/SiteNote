/* SiteNote 3D Notebook Shelf Hero
   User-owned archive starting empty with "+ NEW NOTEBOOK" creator tape.
   Pure vanilla JS animation engine (requestAnimationFrame + Web Animations API).
   Zero external animation libraries, zero CSS @keyframes, zero opacity fades. */

import { notebookPalette, hashString } from './archival-palette.mjs';
import {
  MAX_CUSTOM_GROUPS,
  loadGroups,
  createGroup,
  deleteGroup,
  getNotebookGroupId,
  groupNameById,
  assignNotebookGroup
} from './notebook-groups.mjs';

const ART_TYPES = [
  'editorial', 'telemetry', 'grid', 'docs', 'checkout', 'journal',
  'cluster', 'exhibition', 'configurator', 'pipeline', 'directory', 'specimen'
];

const NEW_NOTEBOOK_ITEM = {
  id: '__new__',
  isNew: true,
  num: '+',
  title: 'New Notebook',
  domain: 'ZEPHYR · SLATE',
  mode: 'NEW',
  archived: false,
  notes: 0,
  updated: 'CREATE',
  status: 'TEMPLATE',
  artType: 'blueprint',
  description: 'Start a new SiteNote review notebook for a public HTTPS site.'
};

const INK_CIRCLES = [
  { cx: 105, cy: 165, delay: 0 },
  { cx: 365, cy: 205, delay: 75 },
  { cx: 225, cy: 425, delay: 140 },
  { cx: 95,  cy: 625, delay: 210 },
  { cx: 380, cy: 565, delay: 270 },
  { cx: 240, cy: 765, delay: 335 },
  { cx: 245, cy: 275, delay: 400 }
];

const SVG_NS = 'http://www.w3.org/2000/svg';
const EASE_OUT = 'cubic-bezier(.2,.8,.2,1)';
const EASE_SHEET = 'cubic-bezier(.76,0,.18,1)';

function smoothstep(t) {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function extractDomain(row) {
  const raw = String(row.raw_source || row.source_origin || '').trim();
  if (row.preview_source === 'localhost' && raw) {
    const port = raw.split(':').pop();
    return 'localhost:' + port;
  }
  if (row.preview_source === 'file_folder') return raw || 'local-folder';
  if (!raw) return 'sitenote.local';
  try {
    const parsed = new URL(raw.includes('://') ? raw : 'https://' + raw);
    return parsed.host.replace(/^www\./, '');
  } catch {
    return raw.replace(/^https?:\/\//i, '').replace(/\/.*$/, '') || 'sitenote.local';
  }
}

function formatUpdated(ts, archived) {
  if (archived) return 'ARCHIVED';
  if (!ts || !Number.isFinite(ts)) return 'READY';
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60000);
  if (mins < 2) return 'JUST NOW';
  if (mins < 60) return `${mins}M AGO`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}H AGO`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return 'YESTERDAY';
  if (days < 14) return `${days}D AGO`;
  const weeks = Math.floor(days / 7);
  return `${weeks}W AGO`;
}

function mapNotebookRow(row, index, groups = loadGroups()) {
  const id = String(row.notebook_id || row.owner_key || index);
  const hash = hashString(id + ':' + (row.project_name || ''));
  const pal = notebookPalette(row, index);
  const mode = row.mode === 'flight_deck' ? 'SLATE' : 'ZEPHYR';
  const archived = Boolean(row.is_archived);
  const notes = Number(row.total_count) || 0;
  const openNotes = Number(row.open_count) || 0;
  const domain = extractDomain(row);
  const modeLabel = mode === 'SLATE' ? 'Slate solo review' : 'Zephyr client review';
  const groupId = getNotebookGroupId(row, groups);
  const groupName = groupNameById(groupId, groups);

  return {
    id,
    isNew: false,
    num: String(index + 1).padStart(2, '0'),
    title: row.project_name || 'Untitled Notebook',
    domain,
    mode,
    groupId,
    groupName,
    archived,
    notes,
    updated: formatUpdated(row.last_opened_at, archived),
    status: archived ? 'ARCHIVED' : openNotes > 0 ? 'IN REVIEW' : 'READY',
    coverBg: pal.cover,
    spineBg: pal.spine,
    spineInk: pal.text,
    spineMuted: pal.muted,
    spineLine: pal.line,
    badgeBorder: pal.badge,
    spineAccent: archived ? pal.muted : pal.accent,
    artType: ART_TYPES[hash % ART_TYPES.length],
    description: `${modeLabel} for ${domain}. ${notes} annotation${notes === 1 ? '' : 's'} recorded${openNotes ? ` (${openNotes} open)` : ''}.`,
    owner_key: row.owner_key,
    notebook_id: row.notebook_id,
    raw_source: row.raw_source,
    preview_source: row.preview_source
  };
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v);
  }
  for (const child of children) node.append(child);
  return node;
}

function svgEl(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  for (const child of children) node.append(child);
  return node;
}

function buildPosterArtwork(item, posterMode = false, templateOpts = null) {
  const w = 474, h = 900;
  const g = svgEl('g');

  // Paper base & hairline editorial frame
  g.append(svgEl('rect', { x: 0, y: 0, width: w, height: h, fill: posterMode ? '#EDEBE6' : '#F4F2ED' }));
  g.append(svgEl('rect', {
    x: 24, y: 24, width: w - 48, height: h - 48,
    fill: 'none', stroke: '#141414', 'stroke-width': 1,
    ...(item.isNew ? { 'stroke-dasharray': '6 6' } : {})
  }));

  // Subtle architectural grid lines
  for (let y = 140; y < 860; y += 120) {
    g.append(svgEl('line', { x1: 24, y1: y, x2: w - 24, y2: y, stroke: '#141414', 'stroke-width': 0.5, 'stroke-dasharray': '3 5' }));
  }
  g.append(svgEl('line', { x1: 237, y1: 24, x2: 237, y2: h - 24, stroke: '#141414', 'stroke-width': 0.5, 'stroke-dasharray': '3 5' }));

  const ink = '#141414';
  const cobalt = '#1F3FB0';
  const paper = '#F4F2ED';

  if (item.isNew) {
    const src = templateOpts?.source || 'url';
    const mode = templateOpts?.mode || 'ZEPHYR';
    const port = templateOpts?.port || '3000';
    const fileName = templateOpts?.fileName || '';

    g.append(svgEl('rect', {
      x: 56, y: 120, width: 362, height: 472,
      fill: 'none', stroke: ink, 'stroke-width': 1.5, 'stroke-dasharray': '8 6'
    }));

    if (src === 'local') {
      // Terminal / dev server wireframe
      g.append(svgEl('rect', { x: 84, y: 158, width: 306, height: 40, fill: ink }));
      g.append(svgEl('circle', { cx: 108, cy: 178, r: 5, fill: paper }));
      g.append(svgEl('circle', { cx: 126, cy: 178, r: 5, fill: cobalt }));
      g.append(svgEl('text', {
        x: 148, y: 183, 'font-family': '"Inter Tight", sans-serif', 'font-weight': 600,
        'font-size': 13, 'letter-spacing': '1.2', fill: paper
      }, [document.createTextNode(`HTTP://LOCALHOST:${port}`)]));
      g.append(svgEl('rect', { x: 84, y: 224, width: 306, height: 260, fill: 'none', stroke: cobalt, 'stroke-width': 1.6, 'stroke-dasharray': '6 4' }));
      g.append(svgEl('polyline', { points: '126,318 164,352 126,386', fill: 'none', stroke: cobalt, 'stroke-width': 3.5 }));
      g.append(svgEl('line', { x1: 184, y1: 386, x2: 266, y2: 386, stroke: ink, 'stroke-width': 3.5 }));
    } else if (src === 'file') {
      // Archival file / document wireframe
      g.append(svgEl('polygon', {
        points: '128,176 286,176 346,236 346,496 128,496',
        fill: 'none', stroke: ink, 'stroke-width': 1.8, 'stroke-dasharray': '7 5'
      }));
      g.append(svgEl('polyline', { points: '286,176 286,236 346,236', fill: 'none', stroke: cobalt, 'stroke-width': 2 }));
      g.append(svgEl('circle', { cx: 237, cy: 334, r: 44, fill: 'none', stroke: cobalt, 'stroke-width': 2, 'stroke-dasharray': '5 4' }));
      g.append(svgEl('line', { x1: 237, y1: 312, x2: 237, y2: 356, stroke: cobalt, 'stroke-width': 2.5 }));
      g.append(svgEl('line', { x1: 215, y1: 334, x2: 259, y2: 334, stroke: cobalt, 'stroke-width': 2.5 }));
      if (fileName) {
        g.append(svgEl('text', {
          x: 237, y: 432, 'text-anchor': 'middle', 'font-family': '"Inter Tight", sans-serif', 'font-weight': 600,
          'font-size': 13, 'letter-spacing': '1.1', fill: cobalt
        }, [document.createTextNode(fileName.slice(0, 26).toUpperCase())]));
      }
    } else {
      // Live URL blueprint wireframe
      g.append(svgEl('circle', {
        cx: 237, cy: 356, r: 74,
        fill: 'none', stroke: cobalt, 'stroke-width': 2, 'stroke-dasharray': '6 5'
      }));
      g.append(svgEl('line', { x1: 237, y1: 318, x2: 237, y2: 394, stroke: cobalt, 'stroke-width': 3 }));
      g.append(svgEl('line', { x1: 199, y1: 356, x2: 275, y2: 356, stroke: cobalt, 'stroke-width': 3 }));
      g.append(svgEl('rect', { x: 88, y: 154, width: 120, height: 10, fill: ink }));
      g.append(svgEl('rect', { x: 88, y: 174, width: 84, height: 8, fill: cobalt }));
    }

    g.append(svgEl('rect', { x: 88, y: 536, width: 140, height: 22, fill: 'none', stroke: ink, 'stroke-width': 1.2, 'stroke-dasharray': '4 4' }));
    g.append(svgEl('rect', { x: 246, y: 536, width: 140, height: 22, fill: 'none', stroke: cobalt, 'stroke-width': 1.2, 'stroke-dasharray': '4 4' }));

    if (posterMode) {
      const sourceFooter = src === 'local'
        ? `${mode} · LOCALHOST :${port}`
        : src === 'file'
          ? `${mode} · ${fileName ? fileName.slice(0, 20).toUpperCase() : 'LOCAL FILE'}`
          : `${mode} · LIVE URL (HTTPS)`;
      const sourceHeading = src === 'local'
        ? 'Localhost Preview'
        : src === 'file'
          ? 'Local File Review'
          : 'New Notebook';

      g.append(svgEl('rect', {
        x: 48, y: 676, width: 378, height: 168,
        fill: paper, stroke: ink, 'stroke-width': 1.2, 'stroke-dasharray': '6 5'
      }));
      g.append(svgEl('text', {
        x: 68, y: 714, 'font-family': '"Inter Tight", sans-serif', 'font-weight': 600,
        'font-size': 12, 'letter-spacing': '2.2', fill: cobalt
      }, [document.createTextNode('SITENOTE ARCHIVE · TEMPLATE')]));
      g.append(svgEl('text', {
        x: 68, y: 766, 'font-family': 'Newsreader, Georgia, serif', 'font-weight': 500,
        'font-size': 34, fill: ink
      }, [document.createTextNode(sourceHeading)]));
      g.append(svgEl('text', {
        x: 68, y: 816, 'font-family': '"Inter Tight", sans-serif', 'font-weight': 600,
        'font-size': 12, 'letter-spacing': '1.6', fill: '#6D6A63'
      }, [document.createTextNode(sourceFooter)]));
    }
    return g;
  }

  switch (item.artType) {
    case 'editorial': {
      g.append(svgEl('rect', { x: 56, y: 120, width: 362, height: 220, fill: ink }));
      g.append(svgEl('rect', { x: 76, y: 146, width: 150, height: 18, fill: paper }));
      g.append(svgEl('rect', { x: 76, y: 176, width: 220, height: 10, fill: cobalt }));
      g.append(svgEl('circle', { cx: 344, cy: 230, r: 44, fill: cobalt }));
      g.append(svgEl('rect', { x: 56, y: 374, width: 168, height: 220, fill: 'none', stroke: ink, 'stroke-width': 2 }));
      g.append(svgEl('rect', { x: 250, y: 374, width: 168, height: 220, fill: cobalt }));
      g.append(svgEl('path', { d: 'M78 440 L198 540 M198 440 L78 540', stroke: ink, 'stroke-width': 1.5 }));
      break;
    }
    case 'telemetry': {
      for (let i = 0; i < 4; i++) {
        g.append(svgEl('rect', { x: 56 + i * 94, y: 130, width: 80, height: 64, fill: i === 1 ? cobalt : 'none', stroke: ink, 'stroke-width': 1.5 }));
      }
      g.append(svgEl('polyline', { points: '56,360 120,310 184,335 248,255 312,285 418,220', fill: 'none', stroke: cobalt, 'stroke-width': 4 }));
      g.append(svgEl('polyline', { points: '56,410 140,390 220,420 300,350 418,370', fill: 'none', stroke: ink, 'stroke-width': 2 }));
      g.append(svgEl('rect', { x: 56, y: 470, width: 362, height: 140, fill: ink }));
      for (let r = 0; r < 4; r++) {
        g.append(svgEl('rect', { x: 76, y: 496 + r * 26, width: 320 - r * 36, height: 8, fill: r === 1 ? cobalt : paper }));
      }
      break;
    }
    case 'grid': {
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 2; c++) {
          const fill = (r === 0 && c === 1) || (r === 2 && c === 0) ? cobalt : (r === 1 && c === 0 ? ink : 'none');
          g.append(svgEl('rect', { x: 56 + c * 190, y: 120 + r * 175, width: 172, height: 150, fill, stroke: ink, 'stroke-width': 1.5 }));
        }
      }
      break;
    }
    case 'docs': {
      g.append(svgEl('rect', { x: 56, y: 120, width: 110, height: 490, fill: 'none', stroke: ink, 'stroke-width': 1.5 }));
      for (let i = 0; i < 8; i++) {
        g.append(svgEl('rect', { x: 74, y: 150 + i * 38, width: 74, height: 10, fill: i === 2 ? cobalt : ink }));
      }
      g.append(svgEl('rect', { x: 186, y: 120, width: 232, height: 110, fill: cobalt }));
      g.append(svgEl('rect', { x: 186, y: 254, width: 232, height: 190, fill: ink }));
      g.append(svgEl('rect', { x: 206, y: 282, width: 140, height: 8, fill: paper }));
      g.append(svgEl('rect', { x: 206, y: 304, width: 180, height: 8, fill: cobalt }));
      g.append(svgEl('rect', { x: 206, y: 326, width: 120, height: 8, fill: paper }));
      g.append(svgEl('rect', { x: 186, y: 468, width: 232, height: 142, fill: 'none', stroke: ink, 'stroke-width': 1.5 }));
      break;
    }
    case 'checkout': {
      g.append(svgEl('rect', { x: 56, y: 130, width: 210, height: 460, fill: 'none', stroke: ink, 'stroke-width': 1.8 }));
      g.append(svgEl('rect', { x: 286, y: 130, width: 132, height: 290, fill: ink }));
      g.append(svgEl('rect', { x: 306, y: 350, width: 92, height: 34, fill: cobalt }));
      for (let i = 0; i < 4; i++) {
        g.append(svgEl('rect', { x: 78, y: 170 + i * 74, width: 166, height: 40, fill: i === 2 ? cobalt : 'none', stroke: ink, 'stroke-width': 1.4 }));
      }
      break;
    }
    case 'journal': {
      g.append(svgEl('line', { x1: 80, y1: 140, x2: 394, y2: 140, stroke: ink, 'stroke-width': 4 }));
      g.append(svgEl('line', { x1: 80, y1: 170, x2: 310, y2: 170, stroke: cobalt, 'stroke-width': 4 }));
      g.append(svgEl('rect', { x: 80, y: 210, width: 110, height: 110, fill: cobalt }));
      for (let i = 0; i < 9; i++) {
        const x = i < 4 ? 210 : 80;
        const width = i < 4 ? 184 : 314;
        g.append(svgEl('rect', { x, y: 214 + i * 28, width, height: 8, fill: ink }));
      }
      g.append(svgEl('rect', { x: 80, y: 492, width: 314, height: 100, fill: 'none', stroke: cobalt, 'stroke-width': 2 }));
      break;
    }
    case 'cluster': {
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          const cx = 104 + c * 88;
          const cy = 180 + r * 92;
          const active = (r + c) % 3 === 0;
          g.append(svgEl('circle', { cx, cy, r: 28, fill: active ? cobalt : 'none', stroke: ink, 'stroke-width': 1.8 }));
        }
      }
      g.append(svgEl('rect', { x: 56, y: 540, width: 362, height: 76, fill: ink }));
      g.append(svgEl('rect', { x: 76, y: 566, width: 190, height: 22, fill: cobalt }));
      break;
    }
    case 'exhibition': {
      g.append(svgEl('circle', { cx: 237, cy: 310, r: 145, fill: 'none', stroke: ink, 'stroke-width': 2 }));
      g.append(svgEl('circle', { cx: 237, cy: 310, r: 88, fill: cobalt }));
      g.append(svgEl('rect', { x: 92, y: 495, width: 290, height: 108, fill: ink }));
      g.append(svgEl('rect', { x: 116, y: 525, width: 160, height: 14, fill: paper }));
      break;
    }
    case 'configurator': {
      g.append(svgEl('polygon', { points: '237,130 392,225 392,415 237,510 82,415 82,225', fill: 'none', stroke: ink, 'stroke-width': 2 }));
      g.append(svgEl('polygon', { points: '237,190 335,248 335,365 237,424 139,365 139,248', fill: cobalt }));
      for (let i = 0; i < 5; i++) {
        g.append(svgEl('rect', { x: 76 + i * 68, y: 545, width: 50, height: 50, fill: i === 2 ? ink : 'none', stroke: ink, 'stroke-width': 1.5 }));
      }
      break;
    }
    case 'pipeline': {
      for (let i = 0; i < 4; i++) {
        const y = 145 + i * 116;
        g.append(svgEl('rect', { x: 64, y, width: 346, height: 72, fill: i === 2 ? cobalt : (i === 0 ? ink : 'none'), stroke: ink, 'stroke-width': 1.8 }));
        if (i < 3) g.append(svgEl('line', { x1: 237, y1: y + 72, x2: 237, y2: y + 116, stroke: ink, 'stroke-width': 2 }));
      }
      break;
    }
    case 'directory': {
      for (let i = 0; i < 5; i++) {
        const y = 135 + i * 94;
        g.append(svgEl('line', { x1: 56, y1: y, x2: 418, y2: y, stroke: ink, 'stroke-width': 1.5 }));
        g.append(svgEl('circle', { cx: 88, cy: y + 46, r: 22, fill: i === 1 ? cobalt : ink }));
        g.append(svgEl('rect', { x: 132, y: y + 32, width: 180, height: 12, fill: ink }));
        g.append(svgEl('rect', { x: 132, y: y + 52, width: 110, height: 8, fill: cobalt }));
      }
      break;
    }
    default: {
      g.append(svgEl('text', { x: 237, y: 375, 'text-anchor': 'middle', 'font-family': 'Newsreader, Georgia, serif', 'font-size': 210, fill: ink }, [document.createTextNode('Aa')]));
      g.append(svgEl('line', { x1: 56, y1: 375, x2: 418, y2: 375, stroke: cobalt, 'stroke-width': 2.5 }));
      g.append(svgEl('rect', { x: 56, y: 440, width: 362, height: 150, fill: 'none', stroke: ink, 'stroke-width': 1.5 }));
      g.append(svgEl('rect', { x: 78, y: 465, width: 140, height: 96, fill: cobalt }));
      break;
    }
  }

  g.append(svgEl('circle', { cx: 364, cy: 162, r: 16, fill: paper, stroke: cobalt, 'stroke-width': 2.5 }));
  g.append(svgEl('circle', { cx: 364, cy: 162, r: 5, fill: cobalt }));
  g.append(svgEl('circle', { cx: 124, cy: 486, r: 14, fill: paper, stroke: ink, 'stroke-width': 2 }));
  g.append(svgEl('circle', { cx: 124, cy: 486, r: 4, fill: ink }));

  if (posterMode) {
    g.append(svgEl('rect', { x: 48, y: 676, width: 378, height: 168, fill: paper, stroke: ink, 'stroke-width': 1.2 }));
    g.append(svgEl('text', {
      x: 68, y: 714, 'font-family': '"Inter Tight", sans-serif', 'font-weight': 600,
      'font-size': 12, 'letter-spacing': '2.2', fill: cobalt
    }, [document.createTextNode(`SITENOTE ARCHIVE · NO. ${item.num}`)]));
    g.append(svgEl('text', {
      x: 68, y: 766, 'font-family': 'Newsreader, Georgia, serif', 'font-weight': 500,
      'font-size': 34, fill: ink
    }, [document.createTextNode(item.title)]));
    g.append(svgEl('text', {
      x: 68, y: 816, 'font-family': '"Inter Tight", sans-serif', 'font-weight': 600,
      'font-size': 12, 'letter-spacing': '1.6', fill: '#6D6A63'
    }, [document.createTextNode(`${item.domain.toUpperCase()} / ${item.mode} / ${item.notes} NOTES`)]));
  }

  return g;
}

export function initShelfHero({ openWorkspace, openMcpSettings, openNotebook, createNotebook, deleteNotebook }) {
  const root = document.getElementById('shelf-root');
  if (!root) return null;

  const probe = root.querySelector('.shelf-probe');
  const stage = document.getElementById('shelf-stage');
  const track = document.getElementById('shelf-track');
  const tabsRow = document.getElementById('shelf-tabs');
  const tabInd = document.getElementById('shelf-tab-ind');
  const archivedTabBtn = tabsRow.querySelector('[data-shelf-filter="ARCHIVED"]');
  let tabButtons = [...tabsRow.querySelectorAll('.shelf-tab')];
  const addGroupBtn = document.getElementById('shelf-add-group');
  const groupCapHint = document.getElementById('shelf-group-cap');
  const groupForm = document.getElementById('shelf-group-form');
  const groupInput = document.getElementById('shelf-group-input');
  const groupCancelBtn = document.getElementById('shelf-group-cancel');
  const groupError = document.getElementById('shelf-group-error');
  const playRing = document.getElementById('shelf-play-ring');
  const capTitle = document.getElementById('shelf-cap-title');
  const capSub = document.getElementById('shelf-cap-sub');
  const capMeta = document.getElementById('shelf-cap-meta');
  const prevBtn = document.getElementById('shelf-prev');
  const nextBtn = document.getElementById('shelf-next');
  const workspaceBtn = document.getElementById('shelf-workspace-btn');
  const workspaceAction = workspaceBtn.parentElement;
  const emptyState = document.getElementById('shelf-empty-state');
  const emptyAction = document.getElementById('shelf-empty-action');
  const mcpBtn = document.getElementById('shelf-mcp-btn');
  const listToggle = document.getElementById('shelf-list-toggle');
  const list = document.getElementById('shelf-list');
  const listRows = document.getElementById('shelf-list-rows');
  const listFeedback = document.getElementById('shelf-list-feedback');

  // Detail sheet elements
  const detail = document.getElementById('shelf-detail');
  const detailClose = document.getElementById('ds-close');
  const detailView = document.getElementById('ds-detail-view');
  const createView = document.getElementById('ds-create-view');
  const detailKicker = document.getElementById('ds-kicker');
  const detailTitle = document.getElementById('ds-title');
  const detailMeta = document.getElementById('ds-meta');
  const detailDesc = document.getElementById('ds-desc');
  const detailNote = document.getElementById('ds-note');
  const detailCta = document.getElementById('ds-cta');
  const detailCtaLabel = document.getElementById('ds-cta-label');
  const detailGroupSelect = document.getElementById('ds-detail-group');
  const detailDeleteBtn = document.getElementById('ds-delete');
  const detailDeleteCancelBtn = document.getElementById('ds-delete-cancel');
  const detailError = document.getElementById('ds-error');
  let deleteConfirmArmed = false;
  const createForm = document.getElementById('ds-create-form');
  const createGroupSelect = document.getElementById('ds-create-group');
  const createTitleInput = document.getElementById('ds-create-title');
  const createUrlInput = document.getElementById('ds-create-url');
  const createPortInput = document.getElementById('ds-create-port');
  const createFileInput = document.getElementById('ds-create-file');
  const sourceUrlPanel = document.getElementById('ds-source-url-panel');
  const sourceLocalPanel = document.getElementById('ds-source-local-panel');
  const sourceFilePanel = document.getElementById('ds-source-file-panel');
  const portChips = [...createForm.querySelectorAll('.ds-port-chip')];
  const fileDrop = document.getElementById('ds-file-drop');
  const fileNameOut = document.getElementById('ds-file-name');
  const createSubmitBtn = document.getElementById('ds-create-submit');
  const createSubmitLabel = document.getElementById('ds-create-submit-label');
  const createError = document.getElementById('ds-create-error');
  const detailArt = document.getElementById('ds-poster-art');
  const detailCircles = [...detail.querySelectorAll('#ink-blot-mask circle')];
  let selectedFile = null;

  // Custom cursor elements
  const cursorEl = document.getElementById('shelf-cursor');
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const fineQuery = window.matchMedia('(pointer: fine)');

  let storedNotebooks = [];
  let items = [NEW_NOTEBOOK_ITEM];
  let activeFilter = 'ALL';
  let listMode = false;
  let tapes = [];

  // Geometry & physics state
  let H = 360, ws = 61, d = 190, gap = 11;
  let W = window.innerWidth;
  let stageCy = window.innerHeight / 2;
  let s = 0, T = 0;
  let pointerDown = false, activePointerId = -1, dragStartX = 0, dragStartY = 0, dragStartT = 0, dragMoved = false, dragTarget = null;
  let wheelTimer = 0;
  let hoveredV = -1;
  let mx = W / 2, my = window.innerHeight / 2, cx = mx, cyCur = my, mouseSeen = false;
  let tiltX = 0, tiltY = 0;
  let lastCaptionIndex = 0;
  let lastCaptionId = '';
  let lastNow = performance.now();
  let rafId = 0;
  let lastPose, lastCursor, settlingLift = false;
  let inkRafId = 0;
  let inkTimerId = 0;
  let detailOpen = false;
  let detailBusy = false;
  let activeDetailItem = null;
  let lastFocusTrigger = null;
  let mounted = false;

  const isReduced = () => motionQuery.matches;
  const maxIndex = () => Math.max(0, items.length - 1);
  const clampT = val => Math.max(0, Math.min(maxIndex(), val));

  function filteredItems() {
    let list;
    if (activeFilter === 'ALL') list = storedNotebooks.slice();
    else if (activeFilter === 'ARCHIVED') list = storedNotebooks.filter(n => n.archived);
    else if (activeFilter.startsWith('group:')) {
      const gid = activeFilter.slice(6);
      list = storedNotebooks.filter(n => !n.archived && n.groupId === gid);
    } else list = storedNotebooks.filter(n => !n.archived && n.mode === activeFilter);
    return [...list, NEW_NOTEBOOK_ITEM];
  }

  function renderNotebookList() {
    const rows = items.filter(item => !item.isNew);
    listRows.replaceChildren(...rows.map(item => {
      const button = el('button', { className: 'shelf-list-row', type: 'button', 'aria-label': 'Open ' + item.title }, [
        el('span', { className: 'shelf-list-main' }, [
          el('strong', { text: item.title }),
          el('small', { text: [item.domain, item.mode, item.notes + ' notes', item.updated, item.groupName]
            .filter(Boolean).join(' · ') }),
        ]),
        el('span', { className: 'shelf-list-open', text: 'Open →', 'aria-hidden': 'true' }),
      ]);
      button.addEventListener('click', async () => {
        listFeedback.textContent = 'Opening ' + item.title + '…';
        button.disabled = true;
        try {
          await openNotebook(item);
        } catch (error) {
          listFeedback.textContent = error?.message || 'Could not open this notebook. Try again.';
          button.disabled = false;
          button.focus({ preventScroll: true });
        }
      });
      return el('li', {}, [button]);
    }));
    listFeedback.textContent = rows.length ? '' : 'No notebooks match this filter.';
  }

  function showNotebookList(show) {
    listMode = show;
    root.classList.toggle('shelf-is-list', show);
    list.hidden = !show;
    listToggle.setAttribute('aria-pressed', String(show));
    listToggle.textContent = show ? 'View shelf' : 'View list';
    if (show) renderNotebookList();
    else paintShelf(0);
    positionTabIndicator();
  }

  function captionParts(item) {
    if (item.isNew) {
      const count = storedNotebooks.length;
      const meta = count ? `${count} NOTEBOOK${count === 1 ? '' : 'S'} IN ARCHIVE` : 'EMPTY ARCHIVE · ADD FIRST';
      return { title: 'New Notebook', sub: 'CREATE REVIEW ARCHIVE', meta };
    }
    return {
      title: item.title,
      sub: item.groupName ? `${item.domain} / ${item.mode} · ${item.groupName.toUpperCase()}` : `${item.domain} / ${item.mode}`,
      meta: `${item.notes} NOTES · ${item.updated}`
    };
  }

  function populateGroupSelect(selectEl, groups, selectedValue = '') {
    if (!selectEl) return;
    selectEl.replaceChildren(el('option', { value: '', text: 'None' }));
    for (const g of groups) {
      selectEl.append(el('option', { value: g.id, text: g.name }));
    }
    selectEl.value = groups.some(g => g.id === selectedValue) ? selectedValue : '';
  }

  function syncNotebookGroupsMetadata(groups = loadGroups()) {
    for (const item of storedNotebooks) {
      const valid = item.groupId && groups.some(g => g.id === item.groupId) ? item.groupId : null;
      item.groupId = valid;
      item.groupName = groupNameById(valid, groups);
    }
  }

  function renderGroupTabs() {
    const groups = loadGroups();
    for (const old of tabsRow.querySelectorAll('.shelf-tab-group')) old.remove();

    for (const g of groups) {
      const filterKey = `group:${g.id}`;
      const tabBtn = el('button', {
        className: 'shelf-tab box lbl',
        type: 'button',
        role: 'tab',
        'aria-selected': String(activeFilter === filterKey),
        text: g.name.toUpperCase(),
        dataset: { shelfFilter: filterKey }
      });
      tabBtn.addEventListener('click', () => setFilter(filterKey));

      const delBtn = el('button', {
        className: 'shelf-tab-del box lbl',
        type: 'button',
        'aria-label': `Delete group ${g.name}`,
        title: `Delete ${g.name}`,
        text: '×'
      });
      delBtn.addEventListener('click', event => {
        event.stopPropagation();
        deleteGroup(g.id);
      });

      const wrap = el('div', { className: 'shelf-tab-group' }, [tabBtn, delBtn]);
      tabsRow.insertBefore(wrap, archivedTabBtn);
    }

    tabButtons = [...tabsRow.querySelectorAll('.shelf-tab')];
    if (activeFilter.startsWith('group:') && !groups.some(g => `group:${g.id}` === activeFilter)) {
      activeFilter = 'ALL';
    }
    applyFilterUI(activeFilter);

    const atCap = groups.length >= MAX_CUSTOM_GROUPS;
    addGroupBtn.disabled = atCap;
    groupCapHint.hidden = !atCap;
    if (atCap) groupForm.hidden = true;

    populateGroupSelect(createGroupSelect, groups, createGroupSelect?.value || '');
    populateGroupSelect(detailGroupSelect, groups, activeDetailItem?.groupId || '');
  }

  function measure() {
    W = window.innerWidth;
    const measured = probe.getBoundingClientRect().height;
    H = measured > 40 ? measured : Math.min(window.innerHeight * 0.46, W * 0.31);
    ws = H * 142 / 840;
    d = H * 474 / 900;
    gap = H * 0.03;
    root.style.setProperty('--ws', ws + 'px');
    root.style.setProperty('--d', d + 'px');
    root.style.setProperty('--H-px', H + 'px');
    const stageRect = stage.getBoundingClientRect();
    stageCy = stageRect.top + stageRect.height / 2;
    positionTabIndicator();
  }

  function positionTabIndicator() {
    const activeTab = tabButtons.find(b => b.dataset.shelfFilter === activeFilter) || tabButtons[0];
    if (!activeTab) return;
    tabInd.style.width = activeTab.offsetWidth + 'px';
    tabInd.style.transform = `translateX(${activeTab.offsetLeft}px)`;
  }

  function updateArrows() {
    const max = maxIndex();
    const cur = Math.round(clampT(T));
    const single = items.length <= 1;
    prevBtn.disabled = single || cur <= 0;
    prevBtn.hidden = single || cur <= 0;
    nextBtn.disabled = single || cur >= max;
    nextBtn.hidden = single || cur >= max;
  }

  function buildTapes() {
    if (listMode) renderNotebookList();
    track.textContent = '';
    tapes = [];

    const frag = document.createDocumentFragment();
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const sp = el('div', { className: `sp ${item.isNew ? 'is-new' : ''}` }, [
        el('div', { className: 'sp-top' }, [
          item.isNew
            ? svgEl('svg', { class: 'sp-plus', viewBox: '0 0 16 16', 'aria-hidden': 'true' }, [
                svgEl('line', { x1: 8, y1: 2, x2: 8, y2: 14 }),
                svgEl('line', { x1: 2, y1: 8, x2: 14, y2: 8 })
              ])
            : el('span', { className: 'sp-mark' }),
          el('span', { className: 'sp-brand', text: 'SITENOTE' })
        ]),
        el('span', { className: 'sp-title', text: item.isNew ? 'New Notebook' : item.title }),
        el('div', { className: 'sp-bottom' }, [
          el('span', {
            className: `sp-badge ${item.isNew ? 'is-new' : item.mode === 'ZEPHYR' ? 'is-zephyr' : 'is-slate'}`,
            text: item.isNew ? 'ZEPHYR / SLATE' : item.mode
          })
        ])
      ]);
      if (!item.isNew) {
        sp.style.setProperty('--sp-bg', item.spineBg);
        sp.style.setProperty('--sp-ink', item.spineInk);
        sp.style.setProperty('--sp-muted', item.spineMuted);
        sp.style.setProperty('--sp-line', item.spineLine);
        sp.style.setProperty('--sp-badge', item.badgeBorder);
        sp.style.setProperty('--sp-accent', item.spineAccent);
      }

      const artSvg = svgEl('svg', { viewBox: '0 0 474 900', preserveAspectRatio: 'xMidYMid slice', 'aria-hidden': 'true' }, [
        buildPosterArtwork(item, false)
      ]);
      const cv = el('div', { className: `cv ${item.isNew ? 'is-new' : ''}`, dataset: { active: 'false' } }, [
        el('div', { className: 'cv-head' }, [
          el('span', { className: 'cv-kicker', text: item.isNew ? 'ARCHIVE TEMPLATE' : 'A SITENOTE REVIEW' }),
          el('span', { className: 'cv-num', text: item.isNew ? 'NEW' : 'NO. ' + item.num })
        ]),
        el('h3', { className: 'cv-title', text: item.isNew ? '+ New Notebook' : item.title }),
        el('div', { className: `cv-art ${item.isNew ? 'is-new' : ''}` }, [artSvg]),
        el('div', { className: 'cv-foot' }, [
          el('span', { className: 'cv-domain', text: item.isNew ? 'START REVIEW' : item.domain }),
          el('span', {
            className: `cv-badge ${item.isNew ? 'is-new' : item.mode === 'ZEPHYR' ? 'is-zephyr' : 'is-slate'}`,
            text: item.isNew ? 'ZEPHYR / SLATE' : item.mode
          })
        ])
      ]);
      if (!item.isNew) {
        cv.style.setProperty('--cv-bg', item.coverBg);
        cv.style.setProperty('--cv-ink', item.spineInk);
        cv.style.setProperty('--cv-muted', item.spineMuted);
        cv.style.setProperty('--cv-line', item.spineLine);
        cv.style.setProperty('--cv-badge', item.badgeBorder);
        cv.style.setProperty('--cv-accent', item.spineAccent);
      }

      const tape = el('div', {
        className: `tape ${item.isNew ? 'is-new' : ''}`,
        role: 'button',
        tabindex: i === 0 ? '0' : '-1',
        'aria-label': item.isNew ? 'Create a new notebook' : `${item.title}, ${item.mode} notebook for ${item.domain}`,
        dataset: { v: String(i) }
      }, [sp, cv]);

      tape.addEventListener('pointerenter', () => { hoveredV = i; });
      tape.addEventListener('pointerleave', () => { if (hoveredV === i) hoveredV = -1; });
      tape.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openDetail(item, tape);
        }
      });

      frag.append(tape);
      tapes.push({ el: tape, sp, cv, v: i, item, lift: 0 });
    }
    track.append(frag);
    // The new nodes need a first paint even when geometry and selection match.
    lastPose = undefined;
    paintShelf(0);
  }

  function activeItemIndex() {
    return Math.round(clampT(T));
  }

  function animateMaskLine(container, text, className, dir) {
    const outgoing = [...container.querySelectorAll('.cap-span')];
    const incoming = el('span', { className: `cap-span ${className}`, text });
    container.append(incoming);
    const dur = isReduced() ? 1 : 650;
    const shift = dir * 105;

    for (const old of outgoing) {
      old.getAnimations().forEach(a => a.cancel());
      const anim = old.animate(
        [{ transform: 'translateY(0%)' }, { transform: `translateY(${-shift}%)` }],
        { duration: dur, easing: EASE_OUT, fill: 'forwards' }
      );
      anim.finished.then(() => old.remove()).catch(() => old.remove());
    }

    incoming.animate(
      [{ transform: `translateY(${shift}%)` }, { transform: 'translateY(0%)' }],
      { duration: dur, easing: EASE_OUT, fill: 'both' }
    );
  }

  function setCaptionImmediate(item) {
    const parts = captionParts(item);
    capTitle.replaceChildren(el('span', { className: 'cap-span cap-title-text', text: parts.title }));
    capSub.replaceChildren(el('span', { className: 'cap-span cap-sub-text lbl', text: parts.sub }));
    capMeta.replaceChildren(el('span', { className: 'cap-span cap-meta-text', text: parts.meta }));
    lastCaptionIndex = activeItemIndex();
    lastCaptionId = item.id;
  }

  function syncCaptionToTarget() {
    const nextIdx = activeItemIndex();
    const item = items[nextIdx];
    if (!item) return;
    if (nextIdx === lastCaptionIndex && item.id === lastCaptionId) return;
    const dir = nextIdx >= lastCaptionIndex ? 1 : -1;
    lastCaptionIndex = nextIdx;
    lastCaptionId = item.id;
    const parts = captionParts(item);
    animateMaskLine(capTitle, parts.title, 'cap-title-text', dir);
    animateMaskLine(capSub, parts.sub, 'cap-sub-text lbl', dir);
    animateMaskLine(capMeta, parts.meta, 'cap-meta-text', dir);
  }

  function applyFilterUI(filterKey) {
    activeFilter = filterKey;
    for (const btn of tabButtons) {
      btn.setAttribute('aria-selected', String(btn.dataset.shelfFilter === filterKey));
    }
    positionTabIndicator();
  }

  function setFilter(filterKey) {
    if (filterKey === activeFilter) return;
    applyFilterUI(filterKey);
    items = filteredItems();
    s = 0;
    T = 0;
    hoveredV = -1;
    buildTapes();
    setCaptionImmediate(items[0]);
    updateArrows();
  }

  function activeCoverRect() {
    let best = tapes[0], bestAbs = Infinity;
    for (const t of tapes) {
      const r = Math.abs(t.v - s);
      if (r < bestAbs) { bestAbs = r; best = t; }
    }
    return best ? best.cv.getBoundingClientRect() : {
      top: window.innerHeight * 0.25, right: window.innerWidth * 0.65,
      bottom: window.innerHeight * 0.75, left: window.innerWidth * 0.35
    };
  }

  function visibleDetailLines() {
    const activeContainer = activeDetailItem?.isNew ? createView : detailView;
    return [...activeContainer.querySelectorAll('.ds-line')];
  }

  function cancelDetailAnimations() {
    cancelAnimationFrame(inkRafId);
    clearTimeout(inkTimerId);
    detail.getAnimations().forEach(a => a.cancel());
    for (const line of detail.querySelectorAll('.ds-line')) line.getAnimations().forEach(a => a.cancel());
  }

  function setInkCirclesRadius(radius) {
    for (const c of detailCircles) c.setAttribute('r', String(radius));
  }

  function startInkBlotReveal() {
    if (isReduced()) {
      setInkCirclesRadius(720);
      return;
    }
    setInkCirclesRadius(0);
    const delayStart = 520;
    const growDur = 1250;
    inkTimerId = setTimeout(() => {
      const t0 = performance.now();
      const step = now => {
        const elapsed = now - t0;
        let allDone = true;
        for (let i = 0; i < detailCircles.length; i++) {
          const local = elapsed - INK_CIRCLES[i].delay;
          if (local <= 0) {
            detailCircles[i].setAttribute('r', '0');
            allDone = false;
          } else {
            const p = Math.min(1, local / growDur);
            const eased = 1 - Math.pow(1 - p, 3);
            detailCircles[i].setAttribute('r', (eased * 720).toFixed(1));
            if (p < 1) allDone = false;
          }
        }
        if (!allDone && detailOpen) inkRafId = requestAnimationFrame(step);
      };
      inkRafId = requestAnimationFrame(step);
    }, delayStart);
  }

  function currentTemplateOpts() {
    return {
      source: createForm.elements.dsSource.value,
      mode: createForm.elements.dsMode.value,
      port: createPortInput.value.trim() || '3000',
      fileName: selectedFile?.name || ''
    };
  }

  function syncCreateSourcePanels() {
    const src = createForm.elements.dsSource.value;
    sourceUrlPanel.hidden = src !== 'url';
    sourceLocalPanel.hidden = src !== 'local';
    sourceFilePanel.hidden = src !== 'file';
    createError.textContent = '';
    for (const chip of portChips) {
      chip.setAttribute('aria-pressed', String(chip.dataset.port === createPortInput.value.trim()));
    }
    if (detailOpen && activeDetailItem?.isNew) {
      detailArt.replaceChildren(buildPosterArtwork(activeDetailItem, true, currentTemplateOpts()));
    }
  }

  function setSelectedFile(file) {
    selectedFile = file || null;
    fileDrop.classList.toggle('has-file', !!selectedFile);
    fileNameOut.textContent = selectedFile ? selectedFile.name : 'NO FILE SELECTED';
    createError.textContent = '';
    if (detailOpen && activeDetailItem?.isNew) {
      detailArt.replaceChildren(buildPosterArtwork(activeDetailItem, true, currentTemplateOpts()));
    }
  }

  function resetDeleteConfirm() {
    deleteConfirmArmed = false;
    detailDeleteBtn.disabled = false;
    detailDeleteBtn.classList.remove('is-confirming');
    detailDeleteBtn.textContent = 'DELETE NOTEBOOK';
    detailDeleteCancelBtn.hidden = true;
  }

  function openDetail(item, triggerEl) {
    if (detailOpen || detailBusy) return;
    detailBusy = true;
    detailOpen = true;
    activeDetailItem = item;
    lastFocusTrigger = triggerEl || document.activeElement;
    resetDeleteConfirm();

    cancelDetailAnimations();

    if (item.isNew) {
      detailView.hidden = true;
      createView.hidden = false;
      detail.setAttribute('aria-labelledby', 'ds-create-heading');
      createForm.reset();
      createForm.elements.dsSource.value = 'url';
      createPortInput.value = '3000';
      setSelectedFile(null);
      const defaultMode = activeFilter === 'SLATE' ? 'SLATE' : 'ZEPHYR';
      createForm.elements.dsMode.value = defaultMode;
      const groups = loadGroups();
      const defaultGroup = activeFilter.startsWith('group:') ? activeFilter.slice(6) : '';
      populateGroupSelect(createGroupSelect, groups, defaultGroup);
      syncCreateSourcePanels();
      createError.textContent = '';
      createSubmitBtn.disabled = false;
      createSubmitLabel.textContent = 'CREATE NOTEBOOK';
    } else {
      createView.hidden = true;
      detailView.hidden = false;
      detail.setAttribute('aria-labelledby', 'ds-title');
      detailError.textContent = '';
      detailCta.disabled = false;
      const groups = loadGroups();
      populateGroupSelect(detailGroupSelect, groups, item.groupId || '');
      detailKicker.textContent = item.groupName ? `${item.mode} · ${item.groupName.toUpperCase()} · ${item.domain}` : `${item.mode} · ${item.domain}`;
      detailTitle.textContent = item.title;
      detailMeta.textContent = `${item.mode} / ${item.notes} ANNOTATIONS / ${item.status}`;
      detailDesc.textContent = item.description;
      detailNote.textContent = 'Synced via SiteNote MCP Server';
      detailCtaLabel.textContent = item.mode === 'SLATE' ? 'OPEN IN SLATE' : 'OPEN IN ZEPHYR';
    }

    detailArt.replaceChildren(buildPosterArtwork(item, true, item.isNew ? currentTemplateOpts() : null));

    const rect = activeCoverRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const top = Math.max(0, rect.top);
    const right = Math.max(0, vw - rect.right);
    const bottom = Math.max(0, vh - rect.bottom);
    const left = Math.max(0, rect.left);

    detail.hidden = false;
    detail.scrollTop = 0;

    const reduced = isReduced();
    const sheetAnim = detail.animate([
      { clipPath: `inset(${top}px ${right}px ${bottom}px ${left}px round 3px)`, transform: 'rotate(-4.5deg)' },
      { clipPath: 'inset(0px 0px 0px 0px round 0px)', transform: 'rotate(0deg)' }
    ], {
      duration: reduced ? 1 : 1050,
      easing: EASE_SHEET,
      fill: 'forwards'
    });

    visibleDetailLines().forEach((line, i) => {
      line.animate([
        { transform: 'translateY(110%)' },
        { transform: 'translateY(0%)' }
      ], {
        duration: reduced ? 1 : 900,
        delay: reduced ? 0 : 620 + i * 75,
        easing: EASE_OUT,
        fill: 'both'
      });
    });

    startInkBlotReveal();

    sheetAnim.finished.then(() => {
      detailBusy = false;
      if (item.isNew) createTitleInput.focus({ preventScroll: true });
      else detailClose.focus({ preventScroll: true });
    }).catch(() => { detailBusy = false; });
  }

  function closeDetail(restoreFocus = true) {
    if (!detailOpen || detailBusy) return;
    detailBusy = true;
    detailOpen = false;
    cancelAnimationFrame(inkRafId);
    clearTimeout(inkTimerId);

    const rect = activeCoverRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const top = Math.max(0, rect.top);
    const right = Math.max(0, vw - rect.right);
    const bottom = Math.max(0, vh - rect.bottom);
    const left = Math.max(0, rect.left);

    const reduced = isReduced();
    const closeAnim = detail.animate([
      { clipPath: 'inset(0px 0px 0px 0px round 0px)', transform: 'rotate(0deg)' },
      { clipPath: `inset(${top}px ${right}px ${bottom}px ${left}px round 3px)`, transform: 'rotate(-4.5deg)' }
    ], {
      duration: reduced ? 1 : 850,
      easing: EASE_SHEET,
      fill: 'forwards'
    });

    closeAnim.finished.then(() => {
      cancelDetailAnimations();
      setInkCirclesRadius(0);
      detail.hidden = true;
      detailBusy = false;
      if (restoreFocus && lastFocusTrigger?.focus) lastFocusTrigger.focus({ preventScroll: true });
    }).catch(() => {
      cancelDetailAnimations();
      detail.hidden = true;
      detailBusy = false;
    });
  }

  function updateCursorState(target) {
    if (!fineQuery.matches || window.innerWidth <= 767 || !mouseSeen) {
      cursorEl.classList.add('is-idle');
      return;
    }
    cursorEl.classList.remove('is-idle');
    if (!target) {
      cursorEl.dataset.state = 'default';
      return;
    }
    if (target.closest('button, a, input, label, [role="tab"]')) {
      cursorEl.dataset.state = 'btn';
      return;
    }
    if (!detailOpen) {
      const cv = target.closest('.cv[data-active="true"]');
      if (cv) {
        cursorEl.dataset.state = 'cover';
        return;
      }
      if (target.closest('.sp')) {
        cursorEl.dataset.state = 'spine';
        return;
      }
    }
    cursorEl.dataset.state = 'default';
  }

  function tick(now) {
    rafId = requestAnimationFrame(tick);
    if (!mounted || document.body.classList.contains('workspace-open') || !document.body.classList.contains('shelf-active')) return;

    const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;
    const reduced = isReduced();

    // Spring s -> T
    if (reduced) {
      s = T;
    } else {
      const k = dragMoved ? 18 : 5.2;
      s += (T - s) * (1 - Math.exp(-k * dt));
      if (Math.abs(T - s) < 0.0001 && !dragMoved) s = T;
    }

    // Active cover mouse tilt
    let targetTiltX = 0, targetTiltY = 0;
    if (!reduced && !dragMoved && !detailOpen && mouseSeen && Math.abs(T - s) < 0.3 &&
        Math.abs(mx - W / 2) <= 0.55 * d && Math.abs(my - stageCy) <= 0.55 * H) {
      targetTiltY = ((mx - W / 2) / (0.55 * d)) * 9;
      targetTiltX = -((my - stageCy) / (H / 2)) * 6;
    }
    const tiltFactor = reduced ? 1 : 1 - Math.exp(-7 * dt);
    tiltX += (targetTiltX - tiltX) * tiltFactor;
    tiltY += (targetTiltY - tiltY) * tiltFactor;
    if (Math.abs(targetTiltX - tiltX) < .001) tiltX = targetTiltX;
    if (Math.abs(targetTiltY - tiltY) < .001) tiltY = targetTiltY;

    // The cursor can move without changing the shelf pose.
    if (fineQuery.matches && window.innerWidth > 767 && mouseSeen) {
      const curFactor = reduced ? 1 : 1 - Math.exp(-16 * dt);
      cx += (mx - cx) * curFactor;
      cyCur += (my - cyCur) * curFactor;
      const transform = `translate3d(${cx.toFixed(2)}px, ${cyCur.toFixed(2)}px, 0)`;
      if (lastCursor !== transform) {
        cursorEl.style.transform = transform;
        lastCursor = transform;
      }
    }

    paintShelf(reduced ? 1 : 1 - Math.exp(-12 * dt));
  }

  function paintShelf(liftFactor) {
    // Initial layout and animation share a pose so the first frame isn't a duplicate repaint.
    const pose = [W, H, stageCy, s, T, tiltX, tiltY, hoveredV, detailOpen].join(',');
    if (lastPose === pose && !settlingLift) return;
    lastPose = pose;
    settlingLift = false;
    const cullLimit = W / 2 + 1.5 * d;

    for (let i = 0; i < tapes.length; i++) {
      const t = tapes[i];
      const r = t.v - s;
      const absR = Math.abs(r);
      const B = absR < 1 ? (r + Math.sin(Math.PI * r) / Math.PI) / 2 : (r > 0 ? 0.5 : -0.5);
      const x = r * (ws + gap) + (d - ws + 1.6 * gap) * B;

      if (Math.abs(x) > cullLimit) {
        if (t.el.style.display !== 'none') t.el.style.display = 'none';
        continue;
      }
      if (t.el.style.display === 'none') t.el.style.display = '';

      const o = smoothstep(Math.max(0, 1 - absR));
      const wantLift = hoveredV === t.v && absR > 0.5 ? 1 : 0;
      t.lift += (wantLift - t.lift) * liftFactor;
      if (Math.abs(wantLift - t.lift) < .001) t.lift = wantLift;
      else settlingLift = true;

      const z = o * 0.2 * H;
      const y = -o * 0.025 * H - t.lift * 0.045 * H;

      const angleY = -90 * o + tiltY * o;
      t.el.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, ${z.toFixed(2)}px) rotateZ(${(-4.5 * o).toFixed(3)}deg) rotateX(${(tiltX * o).toFixed(3)}deg)`;
      t.sp.style.transform = `rotateY(${angleY.toFixed(3)}deg) translateZ(calc(var(--d) / 2))`;
      t.cv.style.transform = `rotateY(${(angleY + 90).toFixed(3)}deg) translateZ(calc(var(--ws) / 2))`;
      t.el.style.zIndex = String(Math.round(100 - absR * 4));
      t.sp.style.setProperty('--shade', (o * 0.55).toFixed(3));
      t.cv.style.setProperty('--shade', ((1 - o) * 0.5).toFixed(3));
      const active = absR < 0.35 && Math.abs(T - s) < 0.35 ? 'true' : 'false';
      if (t.cv.dataset.active !== active) t.cv.dataset.active = active;
    }

    // Play ring positioning & scale
    const ringScale = smoothstep(Math.max(0, 1 - Math.abs(T - s) * 3));
    playRing.style.left = (W / 2 - 0.5 * d - 6).toFixed(1) + 'px';
    playRing.style.top = (stageCy + 0.36 * H).toFixed(1) + 'px';
    playRing.style.transform = `translate(-50%, -50%) scale(${ringScale.toFixed(4)})`;
    playRing.style.pointerEvents = ringScale > 0.2 && !detailOpen ? 'auto' : 'none';
    playRing.style.visibility = ringScale > 0.01 ? 'visible' : 'hidden';
  }

  function stepShelf(delta) {
    if (detailOpen) return;
    const next = clampT(Math.round(T) + delta);
    if (next === Math.round(T)) return;
    T = next;
    syncCaptionToTarget();
    updateArrows();
  }

  // Event listeners
  for (const btn of tabButtons) {
    btn.addEventListener('click', () => setFilter(btn.dataset.shelfFilter));
  }

  addGroupBtn.addEventListener('click', () => {
    groupError.textContent = '';
    if (!groupForm.hidden) {
      groupForm.hidden = true;
      return;
    }
    groupInput.value = '';
    groupForm.hidden = false;
    groupInput.focus();
  });

  groupCancelBtn.addEventListener('click', () => {
    groupForm.hidden = true;
    groupError.textContent = '';
  });

  groupForm.addEventListener('submit', event => {
    event.preventDefault();
    groupError.textContent = '';
    try {
      const { group } = createGroup(groupInput.value);
      groupInput.value = '';
      groupForm.hidden = true;
      setFilter(`group:${group.id}`);
    } catch (error) {
      groupError.textContent = error?.message || 'Could not create group.';
      groupInput.focus();
    }
  });

  detailGroupSelect.addEventListener('change', () => {
    if (!activeDetailItem || activeDetailItem.isNew) return;
    const nextGroupId = assignNotebookGroup(activeDetailItem.id, detailGroupSelect.value || null);
    const groups = loadGroups();
    const nextName = groupNameById(nextGroupId, groups);
    activeDetailItem.groupId = nextGroupId;
    activeDetailItem.groupName = nextName;
    storedNotebooks = storedNotebooks.map(n => n.id === activeDetailItem.id
      ? { ...n, groupId: nextGroupId, groupName: nextName }
      : n);
    detailKicker.textContent = nextName
      ? `${activeDetailItem.mode} · ${nextName.toUpperCase()} · ${activeDetailItem.domain}`
      : `${activeDetailItem.mode} · ${activeDetailItem.domain}`;
    items = filteredItems();
    const nextIdx = clampT(Math.max(0, items.findIndex(it => it.id === activeDetailItem.id)));
    T = nextIdx;
    s = nextIdx;
    buildTapes();
    setCaptionImmediate(items[nextIdx] || items[0]);
    updateArrows();
  });

  prevBtn.addEventListener('click', event => { event.stopPropagation(); stepShelf(-1); });
  nextBtn.addEventListener('click', event => { event.stopPropagation(); stepShelf(1); });

  listToggle.addEventListener('click', () => showNotebookList(!listMode));

  playRing.addEventListener('pointerdown', event => event.stopPropagation());
  playRing.addEventListener('click', event => {
    event.stopPropagation();
    if (detailOpen) return;
    const active = items[activeItemIndex()];
    if (active) openDetail(active, playRing);
  });

  detailClose.addEventListener('click', () => closeDetail(true));

  detailCta.addEventListener('click', async () => {
    if (!activeDetailItem || activeDetailItem.isNew || detailCta.disabled) return;
    detailError.textContent = '';
    detailCta.disabled = true;
    const prevText = detailCtaLabel.textContent;
    detailCtaLabel.textContent = 'OPENING WORKSPACE…';
    try {
      await openNotebook(activeDetailItem);
    } catch (error) {
      detailError.textContent = error?.message || 'Could not open notebook.';
      detailCta.disabled = false;
      detailCtaLabel.textContent = prevText;
    }
  });

  detailDeleteCancelBtn.addEventListener('click', () => resetDeleteConfirm());

  detailDeleteBtn.addEventListener('click', async () => {
    if (!activeDetailItem || activeDetailItem.isNew || detailDeleteBtn.disabled) return;
    if (!deleteConfirmArmed) {
      deleteConfirmArmed = true;
      detailDeleteBtn.classList.add('is-confirming');
      detailDeleteBtn.textContent = 'CONFIRM DELETE';
      detailDeleteCancelBtn.hidden = false;
      detailError.textContent = '';
      return;
    }
    detailError.textContent = '';
    detailCta.disabled = true;
    detailDeleteBtn.disabled = true;
    detailDeleteBtn.textContent = 'DELETING…';
    detailDeleteCancelBtn.hidden = true;
    const targetId = activeDetailItem.id;
    const prevActiveIdx = activeItemIndex();
    try {
      await deleteNotebook?.(activeDetailItem);
      storedNotebooks = storedNotebooks
        .filter(item => item.id !== targetId)
        .map((item, idx) => ({ ...item, num: String(idx + 1).padStart(2, '0') }));
      items = filteredItems();
      const nextIdx = clampT(Math.min(prevActiveIdx, items.length - 1));
      T = nextIdx;
      s = nextIdx;
      hoveredV = -1;
      buildTapes();
      setCaptionImmediate(items[nextIdx] || items[0]);
      updateArrows();
      closeDetail(false);
    } catch (error) {
      detailError.textContent = error?.message || 'Could not delete notebook.';
      detailCta.disabled = false;
      resetDeleteConfirm();
    }
  });

  createForm.addEventListener('change', event => {
    if (event.target.name === 'dsSource' || event.target.name === 'dsMode') {
      syncCreateSourcePanels();
    } else if (event.target === createFileInput) {
      setSelectedFile(createFileInput.files?.[0] || null);
    }
  });

  createPortInput.addEventListener('input', () => syncCreateSourcePanels());
  for (const chip of portChips) {
    chip.addEventListener('click', () => {
      createPortInput.value = chip.dataset.port;
      syncCreateSourcePanels();
      createPortInput.focus({ preventScroll: true });
    });
  }

  fileDrop.addEventListener('dragover', event => {
    event.preventDefault();
    fileDrop.classList.add('is-dragover');
  });
  fileDrop.addEventListener('dragleave', () => fileDrop.classList.remove('is-dragover'));
  fileDrop.addEventListener('drop', event => {
    event.preventDefault();
    fileDrop.classList.remove('is-dragover');
    const file = event.dataTransfer?.files?.[0];
    if (file) setSelectedFile(file);
  });

  createForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (createSubmitBtn.disabled) return;
    createError.textContent = '';
    const title = createTitleInput.value.trim();
    const source = createForm.elements.dsSource.value;
    const url = createUrlInput.value.trim();
    const port = createPortInput.value.trim();
    const fileName = selectedFile?.name || '';
    const mode = createForm.elements.dsMode.value;
    const groupId = createGroupSelect?.value || null;
    if (!title) {
      createError.textContent = 'Enter a site title.';
      createTitleInput.focus();
      return;
    }
    if (source === 'url' && !url) {
      createError.textContent = 'Enter a target URL.';
      createUrlInput.focus();
      return;
    }
    if (source === 'local') {
      const portNum = Number(port);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        createError.textContent = 'Enter a local port between 1 and 65535.';
        createPortInput.focus();
        return;
      }
    }
    if (source === 'file' && !fileName) {
      createError.textContent = 'Select a local HTML, asset, or screenshot file.';
      createFileInput.focus();
      return;
    }
    createSubmitBtn.disabled = true;
    createSubmitLabel.textContent = 'CREATING NOTEBOOK…';
    try {
      const createdRow = await createNotebook({ title, source, url, port, fileName, file: selectedFile, mode, groupId });
      const createdId = String(createdRow?.notebook_id || createdRow?.owner_key || '');

      // Ensure active filter shows the newly created notebook
      if (activeFilter === 'ARCHIVED' || (activeFilter !== 'ALL' && activeFilter !== mode)) {
        applyFilterUI('ALL');
      }

      // If saveLocal didn't already push via update(), insert the mapped item cleanly
      if (createdId && !storedNotebooks.some(n => n.id === createdId)) {
        storedNotebooks = [mapNotebookRow(createdRow, 0), ...storedNotebooks].map((item, idx) => ({
          ...item, num: String(idx + 1).padStart(2, '0')
        }));
      }

      items = filteredItems();
      const targetIdx = Math.max(0, items.findIndex(item => item.id === createdId));
      const newTapeIdx = items.length - 1;
      // Keep "+ NEW NOTEBOOK" visually at center during reverse clip-path, then glide to the newly created notebook
      s = newTapeIdx;
      T = targetIdx;
      hoveredV = -1;
      buildTapes();
      setCaptionImmediate(items[targetIdx]);
      updateArrows();
      closeDetail(false);
    } catch (error) {
      createError.textContent = error?.message || 'Could not create notebook.';
      createSubmitBtn.disabled = false;
      createSubmitLabel.textContent = 'CREATE NOTEBOOK';
    }
  });

  workspaceBtn.addEventListener('click', () => {
    if (detailOpen) closeDetail(false);
    openWorkspace();
  });

  mcpBtn.addEventListener('click', () => {
    if (detailOpen) closeDetail(false);
    openMcpSettings();
  });

  // Stage pointer click-to-jump / click-to-open vs drag
  stage.addEventListener('pointerdown', event => {
    if (detailOpen || event.button !== 0) return;
    pointerDown = true;
    activePointerId = event.pointerId;
    dragMoved = false;
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    dragStartT = T;
    dragTarget = event.target;
  });

  stage.addEventListener('pointermove', event => {
    if (!pointerDown || event.pointerId !== activePointerId) return;
    const dx = event.clientX - dragStartX;
    const dy = event.clientY - dragStartY;
    if (!dragMoved && Math.hypot(dx, dy) > 6) {
      dragMoved = true;
      if (items.length > 1) {
        stage.classList.add('is-dragging');
        try { stage.setPointerCapture(event.pointerId); } catch {}
      }
    }
    if (dragMoved && items.length > 1) {
      // A fractional target can cross the same midpoint repeatedly. Update
      // the caption and navigation when the drag commits to a notebook.
      T = clampT(dragStartT - dx / Math.max(40, ws + gap));
    }
  });

  function handleStagePointerEnd(event, cancelled = false) {
    if (!pointerDown || event.pointerId !== activePointerId) return;
    const wasMoved = dragMoved;
    const targetNode = (!cancelled && event.target?.closest?.('.tape[data-v]')) || dragTarget?.closest?.('.tape[data-v]');
    pointerDown = false;
    activePointerId = -1;
    dragMoved = false;
    dragTarget = null;
    stage.classList.remove('is-dragging');
    try {
      if (stage.hasPointerCapture?.(event.pointerId)) stage.releasePointerCapture(event.pointerId);
    } catch {}

    if (wasMoved) {
      if (items.length > 1) {
        T = clampT(Math.round(T));
        syncCaptionToTarget();
        updateArrows();
      }
      return;
    }

    if (cancelled || detailOpen || !targetNode) return;
    const idx = Number(targetNode.dataset.v);
    const entry = tapes.find(t => t.v === idx);
    if (!entry) return;
    const isActive = idx === activeItemIndex() && Math.abs(idx - s) < 0.35 && Math.abs(T - s) < 0.35;
    if (isActive) {
      openDetail(entry.item, targetNode);
    } else {
      T = clampT(idx);
      syncCaptionToTarget();
      updateArrows();
    }
  }

  stage.addEventListener('pointerup', event => handleStagePointerEnd(event, false));
  stage.addEventListener('pointercancel', event => handleStagePointerEnd(event, true));

  // Wheel scrolling + 160ms snap
  root.addEventListener('wheel', event => {
    if (detailOpen || !mounted || document.body.classList.contains('workspace-open') || items.length <= 1) return;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (!delta) return;
    event.preventDefault();
    T = clampT(T + delta * 0.0024);
    syncCaptionToTarget();
    updateArrows();
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => {
      T = clampT(Math.round(T));
      syncCaptionToTarget();
      updateArrows();
    }, 160);
  }, { passive: false });

  // Keyboard navigation
  window.addEventListener('keydown', event => {
    if (!mounted || document.body.classList.contains('workspace-open') || !document.body.classList.contains('shelf-active')) return;
    if (event.key === 'Escape' && detailOpen) {
      event.preventDefault();
      closeDetail(true);
      return;
    }
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (detailOpen) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); stepShelf(-1); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); stepShelf(1); }
    else if (event.key === 'Enter' && !event.target.closest('button, a')) {
      event.preventDefault();
      const active = items[activeItemIndex()];
      if (active) openDetail(active, playRing);
    }
  });

  // Mouse tracking for tilt & custom cursor
  window.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch') return;
    mx = event.clientX;
    my = event.clientY;
    if (!mouseSeen) {
      cx = mx;
      cyCur = my;
      mouseSeen = true;
    }
    updateCursorState(event.target);
  }, { passive: true });

  document.addEventListener('pointerleave', () => {
    mouseSeen = false;
    cursorEl.classList.add('is-idle');
  });

  window.addEventListener('resize', measure);
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => positionTabIndicator());
  }

  window.addEventListener('sitenote:groups-changed', () => {
    const groups = loadGroups();
    syncNotebookGroupsMetadata(groups);
    renderGroupTabs();
    const prevActiveId = items[activeItemIndex()]?.id;
    items = filteredItems();
    const nextIdx = prevActiveId ? Math.max(0, items.findIndex(it => it.id === prevActiveId)) : 0;
    T = clampT(nextIdx);
    s = T;
    buildTapes();
    setCaptionImmediate(items[Math.round(T)] || items[0]);
    updateArrows();
  });

  // Initial empty state mount
  measure();
  renderGroupTabs();
  items = filteredItems();
  buildTapes();
  setCaptionImmediate(items[0]);
  updateArrows();

  return {
    setNotebooks(rows) {
      const prevCount = storedNotebooks.length;
      const groups = loadGroups();
      storedNotebooks = Array.isArray(rows) ? rows.map((r, idx) => mapNotebookRow(r, idx, groups)) : [];
      const isEmpty = storedNotebooks.length === 0;
      root.classList.toggle('shelf-is-empty', isEmpty);
      listToggle.hidden = isEmpty;
      if (isEmpty && listMode) showNotebookList(false);
      emptyState.hidden = !isEmpty;
      const actionSlot = isEmpty ? emptyAction : workspaceAction;
      if (workspaceBtn.parentElement !== actionSlot) actionSlot.append(workspaceBtn);
      workspaceBtn.textContent = isEmpty ? 'Create notebook' : 'WORKSPACE';
      if (detailOpen && activeDetailItem?.isNew) return;
      renderGroupTabs();
      const prevActiveId = items[activeItemIndex()]?.id;
      items = filteredItems();
      let nextIdx = (prevCount === 0 && storedNotebooks.length > 0)
        ? 0
        : (prevActiveId ? items.findIndex(it => it.id === prevActiveId) : 0);
      if (nextIdx < 0) nextIdx = 0;
      T = clampT(nextIdx);
      s = T;
      hoveredV = -1;
      buildTapes();
      setCaptionImmediate(items[Math.round(T)] || items[0]);
      updateArrows();
    },
    mount() {
      if (!mounted) {
        mounted = true;
        lastNow = performance.now();
        if (document.querySelector('#sn-boot:not([hidden])')) {
          window.addEventListener('sitenote:revealed', () => {
            if (mounted) {
              lastNow = performance.now();
              rafId = requestAnimationFrame(tick);
            }
          }, { once: true });
        } else rafId = requestAnimationFrame(tick);
      }
      measure();
      paintShelf(0);
      updateArrows();
    },
    unmount() {
      if (detailOpen) {
        cancelDetailAnimations();
        detail.hidden = true;
        detailOpen = false;
        detailBusy = false;
      }
      mounted = false;
      cancelAnimationFrame(rafId);
    }
  };
}
