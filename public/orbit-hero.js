/* SiteNote 3D Orbit Entrance & Interactive Demo
   Pure CSS 3D + vanilla JS spring physics (1 rAF loop, 4 substeps/frame, dt <= 0.033s). */

import { notebookPalette } from './archival-palette.mjs';
import { loadGroups, getNotebookGroupId, groupNameById } from './notebook-groups.mjs';

const DEMO_BOOKS = [
  {
    id: 'meridian-studio',
    title: 'Meridian Studio',
    domain: 'meridian.studio',
    category: 'Zephyr',
    modeLabel: 'Zephyr · Client',
    notes: 14,
    pinTitle: 'Hero Type Scale',
    pinBody: 'Tighten display tracking at 1280px and align caption baseline to image edge.',
    summary: 'Flagship creative studio site undergoing live client review with pinned typography marks and responsive breakpoint snapshots.',
    covBg: '#1F3FB0', covInk: '#f4f1ea', covAccent: '#f5e72d',
    spBg: '#173291', spInk: '#f4f1ea', endBg: '#ecebe6', endInk: '#141414'
  },
  {
    id: 'kestrel-cloud',
    title: 'Kestrel Cloud',
    domain: 'kestrel.cloud',
    category: 'Slate',
    modeLabel: 'Slate · Solo',
    notes: 9,
    pinTitle: 'Latency Badge Contrast',
    pinBody: 'Increase badge border contrast on dark rows and verify keyboard focus ring.',
    summary: 'Private developer telemetry console review tracking high-density table contrast and interactive stream drawer states.',
    covBg: '#141414', covInk: '#f4f1ea', covAccent: '#1F3FB0',
    spBg: '#141414', spInk: '#f4f1ea', endBg: '#c9b8ee', endInk: '#141414'
  },
  {
    id: 'vespera-docs',
    title: 'Vespera Docs',
    domain: 'docs.vespera.dev',
    category: 'MCP',
    modeLabel: 'MCP · AI-Synced',
    notes: 7,
    pinTitle: 'Sticky Param Rail',
    pinBody: 'Agent lease claimed #04: prevent code snippet horizontal overflow on 390px.',
    summary: 'API documentation notebook synced directly to a coding agent via SiteNote MCP with automated before-and-after verification.',
    covBg: '#1f4a3a', covInk: '#f4f1ea', covAccent: '#f5e72d',
    spBg: '#183b2e', spInk: '#f4f1ea', endBg: '#ecebe6', endInk: '#141414'
  },
  {
    id: 'atelier-nord',
    title: 'Atelier Nord',
    domain: 'atelier-nord.design',
    category: 'UI Audit',
    modeLabel: 'UI Audit',
    notes: 22,
    pinTitle: 'Masonry Gutter Rhythm',
    pinBody: 'Equalize vertical gaps between project plates and soften hover scale curve.',
    summary: 'Architectural portfolio audit calibrating multi-column spacing, image aspect ratios, and editorial caption legibility.',
    covBg: '#ecebe6', covInk: '#141414', covAccent: '#1F3FB0',
    spBg: '#b9b7b2', spInk: '#141414', endBg: '#1F3FB0', endInk: '#f4f1ea'
  },
  {
    id: 'cairn-journal',
    title: 'Cairn Journal',
    domain: 'cairn.press',
    category: 'Slate',
    modeLabel: 'Slate · Solo',
    notes: 11,
    pinTitle: 'Pull-Quote Margin',
    pinBody: 'Restore 18px hanging punctuation offset on longform essay viewports.',
    summary: 'Independent publishing template annotated privately for typographic rhythm, footnote popovers, and print-grade margins.',
    covBg: '#c9b8ee', covInk: '#141414', covAccent: '#141414',
    spBg: '#b39fe0', spInk: '#141414', endBg: '#ecebe6', endInk: '#141414'
  },
  {
    id: 'solstice-pay',
    title: 'Solstice Pay',
    domain: 'solsticepay.com',
    category: 'Zephyr',
    modeLabel: 'Zephyr · Client',
    notes: 18,
    pinTitle: 'Checkout Summary Pin',
    pinBody: 'Stakeholder approved revised currency selector; awaiting mobile QA sign-off.',
    summary: 'Collaborative checkout flow review comparing desktop and 390px mobile states with instant client approval tracking.',
    covBg: '#b9b7b2', covInk: '#141414', covAccent: '#1F3FB0',
    spBg: '#9a9893', spInk: '#141414', endBg: '#1f4a3a', endInk: '#f4f1ea'
  },
  {
    id: 'looma-archive',
    title: 'Looma Archive',
    domain: 'looma.gallery',
    category: 'UI Audit',
    modeLabel: 'UI Audit',
    notes: 15,
    pinTitle: 'Exhibition Plate Crop',
    pinBody: 'Preserve 4:5 portrait framing across tablet breakpoints without clipping titles.',
    summary: 'Curated exhibition microsite undergoing systematic visual QA across gallery cards, index filters, and modal transitions.',
    covBg: '#141414', covInk: '#f4f1ea', covAccent: '#c9b8ee',
    spBg: '#232323', spInk: '#f4f1ea', endBg: '#ecebe6', endInk: '#141414'
  },
  {
    id: 'monolith-type',
    title: 'Monolith Type',
    domain: 'monolithtype.com',
    category: 'MCP',
    modeLabel: 'MCP · AI-Synced',
    notes: 13,
    pinTitle: 'Optical Size Slider',
    pinBody: 'MCP patch applied: clamp variable axis range and update specimen preview.',
    summary: 'Foundry type specimen wired to SiteNote MCP so visual feedback on glyph tables lands directly in the editor.',
    covBg: '#1F3FB0', covInk: '#f4f1ea', covAccent: '#c9b8ee',
    spBg: '#16318f', spInk: '#f4f1ea', endBg: '#f5e72d', endInk: '#141414'
  },
  {
    id: 'tarmac-ci',
    title: 'Tarmac CI',
    domain: 'tarmac.build',
    category: 'Slate',
    modeLabel: 'Slate · Solo',
    notes: 8,
    pinTitle: 'Log Stream Wrapping',
    pinBody: 'Keep ANSI timestamps aligned in narrow split-pane viewports.',
    summary: 'Solo engineering notebook capturing pipeline viewer spacing issues, trace filters, and build status badge clarity.',
    covBg: '#1f4a3a', covInk: '#f4f1ea', covAccent: '#b9b7b2',
    spBg: '#17382b', spInk: '#f4f1ea', endBg: '#c9b8ee', endInk: '#141414'
  },
  {
    id: 'oakhaven-law',
    title: 'Oakhaven Law',
    domain: 'oakhaven.law',
    category: 'Zephyr',
    modeLabel: 'Zephyr · Client',
    notes: 19,
    pinTitle: 'Partner Bio Grid',
    pinBody: 'Client requested higher contrast on practice tags and larger mobile tap targets.',
    summary: 'Client review notebook coordinating accessibility polish, directory filtering, and stakeholder sign-off before launch.',
    covBg: '#f5e72d', covInk: '#141414', covAccent: '#141414',
    spBg: '#ddd024', spInk: '#141414', endBg: '#ecebe6', endInk: '#141414'
  }
];

const STIFFNESS = { x: 120, y: 120, z: 140, rx: 160, ry: 160, rz: 120, s: 170, o: 90, open: 110 };
const DAMPING = { x: 17, y: 17, z: 20, rx: 18, ry: 18, rz: 15, s: 21, o: 19, open: 20 };
const SPRING_KEYS = ['x', 'y', 'z', 'rx', 'ry', 'rz', 's', 'o', 'open'];
const THROW_TOASTS = ['Nice throw.', 'It always comes back.', 'Gravity: optional.'];

function extractDomain(row) {
  const raw = String(row.raw_source || row.source_origin || '').trim();
  if (row.preview_source === 'localhost' && raw) return 'localhost:' + raw.split(':').pop();
  if (row.preview_source === 'file_folder') return raw || 'local-file';
  if (!raw) return 'sitenote.local';
  try {
    const parsed = new URL(raw.includes('://') ? raw : 'https://' + raw);
    return parsed.host.replace(/^www\./, '');
  } catch {
    return raw.replace(/^https?:\/\//i, '').replace(/\/.*$/, '') || 'sitenote.local';
  }
}

function mapUserNotebook(row, idx, groups = loadGroups()) {
  const id = String(row.notebook_id || row.owner_key || idx);
  const pal = notebookPalette(row, idx);
  const isSlate = row.mode === 'flight_deck';
  const category = isSlate ? 'Slate' : 'Zephyr';
  const notes = Number(row.total_count) || 0;
  const openCount = Number(row.open_count) || 0;
  const domain = extractDomain(row);
  const groupId = getNotebookGroupId(row, groups);
  const groupName = groupNameById(groupId, groups);

  return {
    id,
    isUser: true,
    title: row.project_name || 'Untitled Notebook',
    domain,
    category,
    groupId,
    groupName,
    mode: isSlate ? 'SLATE' : 'ZEPHYR',
    modeLabel: isSlate ? 'Slate · Solo' : 'Zephyr · Client',
    notes,
    pinTitle: openCount ? `${openCount} Open Pin${openCount === 1 ? '' : 's'}` : 'Ready for Review',
    pinBody: `${domain} · Saved in your SiteNote workspace.`,
    summary: `Saved ${category} notebook for ${domain}.`,
    owner_key: row.owner_key,
    notebook_id: row.notebook_id,
    raw_source: row.raw_source,
    preview_source: row.preview_source,
    covBg: pal.cover,
    covInk: pal.text,
    covAccent: pal.accent,
    spBg: pal.spine,
    spInk: pal.text,
    endBg: pal.endBg,
    endInk: pal.endInk
  };
}

function sampleTen(list) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, 10);
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v);
  }
  for (const c of children) node.append(c);
  return node;
}

export function initOrbitHero({
  isLoggedIn,
  getAccount,
  signOut,
  openSettings,
  mountAuth,
  reloadNotebooks,
  getMcpConfig,
  verifyMcp,
  createNotebook,
  openUserNotebook
}) {
  const root = document.getElementById('orbit-root');
  if (!root) return null;

  const stage = document.getElementById('orbit-stage');
  const tooltip = document.getElementById('orbit-tooltip');
  const toastEl = document.getElementById('orbit-toast');
  const myShelfCount = document.getElementById('orbit-myshelf-count');
  const acctBtn = document.getElementById('orbit-acct-btn');
  const acctMenu = document.getElementById('orbit-acct-menu');
  const acctAvatar = document.getElementById('orbit-acct-avatar');
  const acctMenuAvatar = document.getElementById('orbit-acct-menu-avatar');
  const acctLabel = document.getElementById('orbit-acct-label');
  const acctName = document.getElementById('orbit-acct-name');
  const acctEmail = document.getElementById('orbit-acct-email');
  const acctSignInBtn = document.getElementById('orbit-acct-signin');
  const acctShelfBtn = document.getElementById('orbit-acct-shelf');
  const acctSettingsBtn = document.getElementById('orbit-acct-settings');
  const acctSignOutBtn = document.getElementById('orbit-acct-signout');
  const ctaLink = root.querySelector('.orbit-cta');
  const goToWorkspace = () => location.assign(ctaLink.href);
  const tryWorkspaceLink = root.querySelector('.orbit-pill-cobalt');
  const miniBookBtn = document.getElementById('orbit-mini-book');
  const searchInput = document.getElementById('orbit-search');
  const searchResults = document.getElementById('orbit-search-results');
  const statusTextEl = document.getElementById('orbit-status-text');
  const filtersContainer = document.getElementById('orbit-filters');
  let filterChips = [...root.querySelectorAll('.orbit-chip')];
  const modeBtns = [...root.querySelectorAll('.orbit-mode-btn')];

  // Focus view elements
  const focusOverlay = document.getElementById('orbit-focus');
  const focusClose = document.getElementById('orbit-focus-close');
  const focusPreview = focusOverlay.querySelector('.orbit-focus-preview');
  const focusPanel = focusOverlay.querySelector('.orbit-focus-panel');
  let focusBox = null;
  const focusKicker = document.getElementById('orbit-focus-kicker');
  const focusTitle = document.getElementById('orbit-focus-title');
  const focusMeta = document.getElementById('orbit-focus-meta');
  const focusDesc = document.getElementById('orbit-focus-desc');
  const focusToggleCover = document.getElementById('orbit-toggle-cover');
  const focusPrev = document.getElementById('orbit-focus-prev');
  const focusNext = document.getElementById('orbit-focus-next');

  // Onboarding book elements
  const onboardEl = document.getElementById('orbit-onboard');
  const obBook = document.getElementById('ob-book');
  const obClose = document.getElementById('ob-close');
  const obSheets = [...onboardEl.querySelectorAll('.ob-sheet')];
  const obClerkHost = document.getElementById('ob-clerk-host');
  const obAuthFallback = document.getElementById('ob-auth-fallback');
  const obAuthStatus = document.getElementById('ob-auth-status');
  const obGuestSkip = document.getElementById('ob-guest-skip');
  const obMcpCode = document.getElementById('ob-mcp-code');
  const obCopyMcp = document.getElementById('ob-copy-mcp');
  const obVerifyMcp = document.getElementById('ob-verify-mcp');
  const obMcpStatus = document.getElementById('ob-mcp-status');
  const obP2Back = document.getElementById('ob-p2-back');
  const obP2Next = document.getElementById('ob-p2-next');
  const obNbForm = document.getElementById('ob-nb-form');
  const obNbTitle = document.getElementById('ob-nb-title');
  const obNbGroup = document.getElementById('ob-nb-group');
  const obNbUrl = document.getElementById('ob-nb-url');
  const obNbPort = document.getElementById('ob-nb-port');
  const obNbFile = document.getElementById('ob-nb-file');
  const obNbFilename = document.getElementById('ob-nb-filename');
  const obSrcUrl = document.getElementById('ob-src-url');
  const obSrcLocal = document.getElementById('ob-src-local');
  const obSrcFile = document.getElementById('ob-src-file');
  const obPortChips = [...obNbForm.querySelectorAll('[data-ob-port]')];
  const obNbError = document.getElementById('ob-nb-error');
  const obP3Back = document.getElementById('ob-p3-back');
  const obP3Skip = document.getElementById('ob-p3-skip');
  const obP3Submit = document.getElementById('ob-p3-submit');

  // Zoom portal elements
  const zoomPortal = document.getElementById('orbit-zoom-portal');
  const ozPage = document.getElementById('oz-page');
  const ozFront = document.getElementById('oz-front');
  const ozTitle = document.getElementById('oz-title');
  const ozSub = document.getElementById('oz-sub');

  let W = window.innerWidth;
  let H = window.innerHeight;
  let BW = 180;
  let BH = 239;
  let orbitSamples = [];
  let orbitTotalLen = 1;
  const phoneLandscape = window.matchMedia('(max-width: 920px) and (max-height: 500px) and (pointer: coarse)');
  const heroContent = root.querySelector('.orbit-hero-inner');
  const topbar = root.querySelector('.orbit-topbar');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let phoneDeck = null;
  let phoneDeckDirty = false;

  let mounted = false;
  let rafId = 0;
  let lastNow = performance.now();
  let startTime = lastNow;
  let phase = 0;
  let phaseV = 0;
  let mx = W / 2, my = H / 2;
  let activeCategory = null;
  let activeGroupId = null;
  let layoutMode = 'orbit';
  let hoveredIdx = -1;
  let grabbedIdx = -1;
  let activePointerId = null;
  let grabOffX = 0, grabOffY = 0, grabStartX = 0, grabStartY = 0, grabMoved = false;
  let ptrVx = 0, ptrVy = 0, lastPtrX = 0, lastPtrY = 0, lastPtrT = 0;
  let bgDragging = false, bgLastX = 0;
  let focusedIdx = -1;
  let focusCoverOpen = false;
  let focusTimer = 0;
  let toastTimer = 0;
  let throwToastIdx = 0;
  let miniFlipTimer = 0;

  let userRows = [];
  let activeDatasetMode = 'demo'; // 'demo' | 'user'
  let activeDataList = DEMO_BOOKS.slice();
  let order = activeDataList.map((_, i) => i);
  const books = [];

  let onboardingOpen = false;
  let onboardPage = 1;
  let authHandle = null;
  let obSelectedFile = null;
  let zooming = false;

  function measure() {
    W = window.innerWidth;
    H = window.innerHeight;
    const probe = books[0]?.el;
    if (probe) {
      // Transforms vary by cover, orbit phase and focus; they are not layout measurements.
      if (probe.offsetWidth > 0) BW = probe.offsetWidth;
      else BW = W < 760 ? Math.min(W * 0.30, 140) : Math.max(130, Math.min(W * 0.128, 230));
    } else {
      BW = W < 760 ? Math.min(W * 0.30, 140) : Math.max(130, Math.min(W * 0.128, 230));
    }
    BH = BW * 1.327;
    const previousDeck = phoneDeck;
    const landscape = phoneLandscape.matches;
    if (W < 760 || landscape) {
      const left = landscape ? W * .51 : 0;
      const top = landscape ? Math.max(100, topbar.offsetHeight + 12) :
        heroContent.offsetTop + heroContent.offsetHeight + 18;
      const height = Math.max(1, H - 70 - top);
      const width = W - left;
      const scale = Math.min(.84, height * .69 / BH, width * .24 / BW);
      phoneDeck = { x: left + width / 2, y: top + height / 2, width, height, scale };
    } else {
      phoneDeck = null;
    }
    if (previousDeck || phoneDeck) {
      phoneDeckDirty ||= !previousDeck || !phoneDeck ||
        Object.keys(phoneDeck).some(key => phoneDeck[key] !== previousDeck[key]);
    }
    buildOrbitArcTable();
  }

  function buildOrbitArcTable() {
    const N = 720;
    const cx = W * 0.5;
    const cy = H * 0.53;
    const rx = (W < 760 ? 0.50 : 0.42) * W;
    const ry = (W < 760 ? 0.42 : 0.43) * H;
    const pts = [];
    let cum = 0;
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const x = cx + rx * Math.sign(ca) * Math.sqrt(Math.abs(ca));
      const y = cy + ry * Math.sign(sa) * Math.sqrt(Math.abs(sa));
      if (i > 0) {
        const prev = pts[i - 1];
        cum += Math.hypot(x - prev.x, y - prev.y);
      }
      pts.push({ x, y, s: cum });
    }
    orbitSamples = pts;
    orbitTotalLen = cum || 1;
  }

  function pointAtFrac(u) {
    const wrapped = ((u % 1) + 1) % 1;
    const target = wrapped * orbitTotalLen;
    let lo = 0, hi = orbitSamples.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (orbitSamples[mid].s < target) lo = mid;
      else hi = mid;
    }
    const a = orbitSamples[lo];
    const b = orbitSamples[hi];
    const span = b.s - a.s || 1;
    const t = (target - a.s) / span;
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  }

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-visible'), 2000);
  }

  function buildBooksDom(list, instant = false) {
    stage.textContent = '';
    books.length = 0;
    activeDataList = list.slice();
    if (phoneDeck) phoneDeckDirty = true;
    order = activeDataList.map((_, i) => i);
    hoveredIdx = -1;
    grabbedIdx = -1;
    activePointerId = null;
    bgDragging = false;

    activeDataList.forEach((data, i) => {
      const shadowEl = el('div', { className: 'bshadow', 'aria-hidden': 'true' });

      const frontFace = el('div', { className: 'front-face' }, [
        el('div', { className: 'cov-top' }, [
          el('span', { text: data.category }),
          el('span', { text: String(i + 1).padStart(2, '0') })
        ]),
        el('div', { className: 'cov-grid' }, [
          el('div', { className: 'cov-grid-cell' }),
          el('div', { className: 'cov-grid-cell is-accent' }),
          el('div', { className: 'cov-grid-cell' }),
          el('div', { className: 'cov-grid-cell' }),
          el('span', { className: 'cov-pin' })
        ]),
        el('div', {}, [
          el('h3', { className: 'cov-title', text: data.title }),
          el('div', { className: 'cov-foot' }, [
            el('span', { text: data.domain }),
            el('span', { text: data.notes + 'p' })
          ])
        ])
      ]);
      frontFace.style.setProperty('--cov-bg', data.covBg);
      frontFace.style.setProperty('--cov-ink', data.covInk);
      frontFace.style.setProperty('--cov-accent', data.covAccent);

      const insideFace = el('div', { className: 'inside' }, [
        el('div', { className: 'inside-plate' }, [
          el('span', { text: 'EX LIBRIS · SITENOTE' }),
          el('strong', { text: data.title }),
          el('span', { text: data.modeLabel })
        ]),
        el('span', { className: 'inside-foot', text: data.domain })
      ]);
      insideFace.style.setProperty('--endpaper', data.endBg);
      insideFace.style.setProperty('--end-ink', data.endInk);

      const front = el('div', { className: 'front' }, [frontFace, insideFace]);

      const page1 = el('div', { className: 'page1' }, [
        el('div', { className: 'p1-head' }, [
          el('span', { text: data.category }),
          el('span', { text: data.notes + ' NOTES' })
        ]),
        el('h4', { className: 'p1-title', text: data.title }),
        el('div', { className: 'p1-pin' }, [
          el('strong', { text: data.pinTitle }),
          el('span', { text: data.pinBody })
        ]),
        el('div', { className: 'p1-foot' }, [
          el('span', { text: data.domain }),
          el('span', { text: data.modeLabel })
        ])
      ]);

      const back = el('div', { className: 'back' });
      back.style.setProperty('--sp-bg', data.spBg);

      const spine = el('div', { className: 'spine' }, [
        el('span', { className: 'spine-title', text: data.title })
      ]);
      spine.style.setProperty('--sp-bg', data.spBg);
      spine.style.setProperty('--sp-ink', data.spInk);

      const bookEl = el('div', {
        className: 'book',
        role: 'button',
        tabindex: '0',
        'aria-label': `${data.title} (${data.modeLabel})`,
        dataset: { index: String(i), userBook: data.isUser ? 'true' : 'false' }
      }, [
        el('div', { className: 'b3d' }, [
          back,
          spine,
          el('div', { className: 'edge-right' }),
          el('div', { className: 'edge-top' }),
          el('div', { className: 'edge-bottom' }),
          page1,
          front
        ])
      ]);

      const state = {
        data,
        index: i,
        el: bookEl,
        shadow: shadowEl,
        p: {
          x: W / 2,
          y: H / 2,
          z: instant ? 120 : 0,
          rx: 0,
          ry: 0,
          rz: (i % 2 ? 1 : -1) * 14,
          s: instant ? 0.55 : 0.15,
          o: instant ? 1 : 0,
          open: 0
        },
        v: { x: 0, y: 0, z: instant ? 80 : 0, rx: 0, ry: 0, rz: (Math.random() - 0.5) * 180, s: 0, o: 0, open: 0 }
      };

      bookEl.addEventListener('pointerenter', () => {
        if (focusedIdx >= 0 || grabbedIdx >= 0 || onboardingOpen || zooming) return;
        hoveredIdx = i;
        tooltip.textContent = `${data.title} · ${data.category}`;
        tooltip.classList.add('is-visible');
      });
      bookEl.addEventListener('pointerleave', () => {
        if (hoveredIdx === i) {
          hoveredIdx = -1;
          tooltip.classList.remove('is-visible');
        }
      });
      bookEl.addEventListener('pointerdown', event => {
        if (event.button !== 0 || activePointerId !== null || focusedIdx >= 0 || onboardingOpen || zooming) return;
        event.stopPropagation();
        activePointerId = event.pointerId;
        grabbedIdx = i;
        grabStartX = event.clientX;
        grabStartY = event.clientY;
        grabMoved = false;
        grabOffX = state.p.x - event.clientX;
        grabOffY = state.p.y - event.clientY;
        lastPtrX = event.clientX;
        lastPtrY = event.clientY;
        lastPtrT = performance.now();
        ptrVx = 0;
        ptrVy = 0;
        bookEl.classList.add('is-grabbed');
        tooltip.classList.remove('is-visible');
        bookEl.setPointerCapture(event.pointerId);
      });
      bookEl.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activateBook(i);
        }
      });

      stage.append(shadowEl, bookEl);
      books.push(state);
    });
  }

  function isMatch(data) {
    if (activeCategory && data.category !== activeCategory) return false;
    if (activeGroupId && data.groupId !== activeGroupId) return false;
    return true;
  }

  function activeBooksList() {
    return order.filter(idx => isMatch(books[idx].data));
  }

  function activateBook(idx) {
    const b = books[idx];
    if (!b) return;
    if (activeDatasetMode === 'user' && b.data.isUser) {
      if (!isLoggedIn()) {
        openOnboardingBook();
        return;
      }
      playBookZoomTransition(() => openUserNotebook(b.data), {
        title: b.data.title,
        sub: b.data.modeLabel
      });
      return;
    }
    openFocus(idx);
  }

  function measureFocusPreview() {
    const rect = focusPreview.getBoundingClientRect();
    focusBox = rect.width && rect.height ? rect : null;
  }

  function openFocus(idx) {
    if (idx < 0 || idx >= books.length || onboardingOpen || zooming) return;
    const openingFocus = focusedIdx < 0;
    focusedIdx = idx;
    focusCoverOpen = false;
    clearTimeout(focusTimer);
    hoveredIdx = -1;
    tooltip.classList.remove('is-visible');
    document.body.classList.add('orbit-focused');
    focusOverlay.classList.add('is-open');
    focusOverlay.setAttribute('aria-hidden', 'false');

    const d = books[idx].data;
    focusKicker.textContent = `${d.modeLabel} · ${d.domain}`;
    focusTitle.textContent = d.title;
    focusMeta.textContent = `${d.notes} Annotations · ${d.category} · MCP Synced`;
    focusDesc.textContent = d.summary;
    focusPanel.scrollTop = 0;
    measureFocusPreview();
    if (openingFocus && focusBox) focusClose.focus({ preventScroll: true });

    focusTimer = setTimeout(() => {
      if (focusedIdx === idx) focusCoverOpen = true;
    }, 650);
  }

  function closeFocus() {
    if (focusedIdx < 0) return;
    clearTimeout(focusTimer);
    const previousBook = books[focusedIdx]?.el;
    const restoreFocus = focusOverlay.contains(document.activeElement);
    focusedIdx = -1;
    focusCoverOpen = false;
    document.body.classList.remove('orbit-focused');
    focusOverlay.classList.remove('is-open');
    focusOverlay.setAttribute('aria-hidden', 'true');
    if (mounted && restoreFocus) previousBook?.focus({ preventScroll: true });
  }

  function stepFocus(delta) {
    if (focusedIdx < 0) return;
    const active = activeBooksList();
    if (!active.length) return;
    const pos = active.indexOf(focusedIdx);
    const next = active[(pos + delta + active.length) % active.length];
    openFocus(next);
  }

  function setLayoutMode(mode) {
    if (layoutMode === mode) return;
    layoutMode = mode;
    document.body.classList.toggle('orbit-grid', mode === 'grid');
    for (const btn of modeBtns) {
      btn.setAttribute('aria-pressed', String(btn.dataset.orbitMode === mode));
    }
    for (const b of books) {
      b.v.rz += (Math.random() - 0.5) * 240;
      b.v.z += 120;
    }
  }

  function syncOrbitGroupFilters() {
    const groups = loadGroups();
    if (activeDatasetMode === 'user') {
      const usedGroups = groups.filter(g => books.some(b => b.data.groupId === g.id));
      if (activeGroupId && !usedGroups.some(g => g.id === activeGroupId)) activeGroupId = null;

      if (statusTextEl) {
        statusTextEl.textContent = ['Zephyr', 'Slate', ...usedGroups.map(g => g.name), 'MCP'].join(' · ');
      }
      if (filtersContainer) {
        filtersContainer.replaceChildren();
        for (const cat of ['Zephyr', 'Slate']) {
          const btn = el('button', {
            className: 'orbit-chip',
            type: 'button',
            'aria-pressed': String(activeCategory === cat),
            text: cat,
            dataset: { orbitCat: cat }
          });
          btn.addEventListener('click', () => toggleFilter({ cat }));
          filtersContainer.append(btn);
        }
        for (const g of usedGroups) {
          const btn = el('button', {
            className: 'orbit-chip',
            type: 'button',
            'aria-pressed': String(activeGroupId === g.id),
            text: g.name,
            dataset: { orbitGroup: g.id }
          });
          btn.addEventListener('click', () => toggleFilter({ groupId: g.id }));
          filtersContainer.append(btn);
        }
        filterChips = [...filtersContainer.querySelectorAll('.orbit-chip')];
      }
    } else {
      activeGroupId = null;
      if (statusTextEl) statusTextEl.textContent = 'Zephyr · Slate · MCP';
      if (filtersContainer) {
        filtersContainer.replaceChildren();
        for (const cat of ['Zephyr', 'Slate', 'MCP', 'UI Audit']) {
          const btn = el('button', {
            className: 'orbit-chip',
            type: 'button',
            'aria-pressed': String(activeCategory === cat),
            text: cat,
            dataset: { orbitCat: cat }
          });
          btn.addEventListener('click', () => toggleFilter({ cat }));
          filtersContainer.append(btn);
        }
        filterChips = [...filtersContainer.querySelectorAll('.orbit-chip')];
      }
    }
  }

  function toggleFilter({ cat = null, groupId = null }) {
    if (groupId) {
      activeGroupId = activeGroupId === groupId ? null : groupId;
      activeCategory = null;
    } else if (cat) {
      activeCategory = activeCategory === cat ? null : cat;
      activeGroupId = null;
    }
    for (const chip of filterChips) {
      const pressed = (chip.dataset.orbitCat && chip.dataset.orbitCat === activeCategory) ||
        (chip.dataset.orbitGroup && chip.dataset.orbitGroup === activeGroupId);
      chip.setAttribute('aria-pressed', String(Boolean(pressed)));
    }
  }

  function shuffleBooks() {
    if (activeDatasetMode === 'user' && userRows.length > 10) {
      const mapped = sampleTen(userRows).map((r, i) => mapUserNotebook(r, i));
      buildBooksDom(mapped, true);
      showToast('Shelf shuffled');
      return;
    }
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (const b of books) {
      b.v.rz += (Math.random() - 0.5) * 320;
      b.v.z += 140;
    }
    showToast('Shelf shuffled');
  }

  // ── Book-Opening Zoom Transition into /workspace or notebook ──────────────
  function playBookZoomTransition(onDone, meta = null) {
    if (zooming) return;
    if (reducedMotion.matches) { onDone(); return; }
    zooming = true;
    closeFocus();
    if (onboardingOpen) closeOnboardingBook(true);
    hoveredIdx = -1;
    tooltip.classList.remove('is-visible');
    document.body.classList.add('orbit-zooming');

    if (meta?.title) ozTitle.textContent = meta.title;
    else ozTitle.replaceChildren(document.createTextNode('Notebook'), el('br'), document.createTextNode('Shelf'));
    ozSub.textContent = meta?.sub || 'OPENING WORKSPACE';

    zoomPortal.hidden = false;
    ozFront.getAnimations().forEach(a => a.cancel());
    ozPage.getAnimations().forEach(a => a.cancel());

    const coverAnim = ozFront.animate([
      { transform: 'rotateY(0deg)' },
      { transform: 'rotateY(-158deg)' }
    ], {
      duration: 190,
      easing: 'cubic-bezier(.22, .85, .3, 1)',
      fill: 'forwards'
    });

    const zoomAnim = ozPage.animate([
      { transform: 'scale(1)' },
      { transform: 'scale(6.8)' }
    ], {
      duration: 240,
      delay: 55,
      easing: 'cubic-bezier(.32, 0, .16, 1)',
      fill: 'forwards'
    });

    Promise.all([coverAnim.finished, zoomAnim.finished]).then(() => {
      onDone();
    }).catch(() => onDone());
  }

  // ── 3D Onboarding Book (3-Page Physical CSS 3D Page-Turn) ──────────────────
  let autoTurnTimer = 0;

  function setOnboardPage(pageNum) {
    clearTimeout(autoTurnTimer);
    onboardPage = pageNum;
    for (const sheet of obSheets) {
      const p = Number(sheet.dataset.page);
      const isFront = p === pageNum;
      sheet.dataset.pos = p < pageNum ? 'turned' : isFront ? 'front' : 'under';
      sheet.setAttribute('aria-hidden', String(!isFront));
      sheet.inert = !isFront;
    }
    if (pageNum === 2) {
      void updateOnboardMcpCode();
    } else if (pageNum === 3) {
      setTimeout(() => obNbTitle.focus({ preventScroll: true }), 260);
    }
  }

  async function updateOnboardMcpCode() {
    obMcpStatus.textContent = 'Ready';
    try {
      const cfg = await getMcpConfig();
      obMcpCode.textContent = cfg;
    } catch {
      obMcpCode.textContent = JSON.stringify({
        mcpServers: { sitenote: { type: 'http', url: new URL('/mcp', location.origin).href } }
      }, null, 2);
    }
  }

  function syncOnboardSourcePanels() {
    const src = obNbForm.elements.obSource.value;
    obSrcUrl.hidden = src !== 'url';
    obSrcLocal.hidden = src !== 'local';
    obSrcFile.hidden = src !== 'file';
    obNbError.textContent = '';
    for (const chip of obPortChips) {
      chip.setAttribute('aria-pressed', String(chip.dataset.obPort === obNbPort.value.trim()));
    }
  }

  function renderAvatarNode(node, user, loggedIn) {
    node.replaceChildren();
    node.classList.toggle('is-signed-in', loggedIn);
    node.classList.toggle('is-signed-out', !loggedIn);
    if (!loggedIn) return;
    if (user?.imageUrl) {
      const img = document.createElement('img');
      img.src = user.imageUrl;
      img.alt = '';
      node.append(img);
    } else {
      node.textContent = user?.initial || 'A';
    }
  }

  function syncAccountUi() {
    const loggedIn = !!isLoggedIn();
    const user = loggedIn ? getAccount?.() : null;
    renderAvatarNode(acctAvatar, user, loggedIn);
    renderAvatarNode(acctMenuAvatar, user, loggedIn);
    acctLabel.textContent = loggedIn ? 'Account' : 'Sign in';
    acctBtn.setAttribute('aria-label', loggedIn ? 'Account and settings' : 'Account, not signed in');
    acctName.textContent = loggedIn ? (user?.name || 'SiteNote Account') : 'Not signed in';
    acctEmail.textContent = loggedIn ? (user?.email || 'Signed in') : 'Sync notebooks & client links';
    acctSignInBtn.hidden = loggedIn;
    acctSignOutBtn.hidden = !loggedIn;
  }

  function setAcctMenuOpen(open) {
    if (open) syncAccountUi();
    acctMenu.hidden = !open;
    acctBtn.setAttribute('aria-expanded', String(open));
  }

  function openOnboardingBookHelperClose() {
    setAcctMenuOpen(false);
  }

  async function openOnboardingBook() {
    if (onboardingOpen || zooming) return;
    openOnboardingBookHelperClose();
    closeFocus();
    hoveredIdx = -1;
    tooltip.classList.remove('is-visible');
    onboardingOpen = true;
    document.body.classList.add('orbit-onboarding');

    obBook.classList.remove('is-open');
    obNbForm.reset();
    if (obNbGroup) {
      obNbGroup.replaceChildren(el('option', { value: '', text: 'None' }));
      for (const g of loadGroups()) {
        obNbGroup.append(el('option', { value: g.id, text: g.name }));
      }
      obNbGroup.value = '';
    }
    obNbPort.value = '3000';
    obSelectedFile = null;
    obNbFilename.textContent = 'Choose HTML, asset, or screenshot…';
    obNbError.textContent = '';
    obAuthStatus.textContent = '';
    obMcpStatus.textContent = 'Ready';
    obMcpStatus.classList.remove('is-verified');
    obVerifyMcp.disabled = false;
    obVerifyMcp.textContent = 'Verify MCP';
    obVerifyMcp.classList.remove('is-verified');
    obP3Submit.disabled = false;
    obP3Submit.textContent = 'Create & Enter Workspace →';
    syncOnboardSourcePanels();
    setOnboardPage(1);

    onboardEl.hidden = false;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (onboardingOpen) obBook.classList.add('is-open');
      });
    });

    authHandle?.cleanup?.();
    authHandle = null;
    obClerkHost.replaceChildren();
    obAuthFallback.hidden = false;
    try {
      const res = await mountAuth(obClerkHost, async () => {
        if (!onboardingOpen) return;
        syncAccountUi();
        const freshRows = await reloadNotebooks();
        setUserNotebooks(freshRows);
        if (freshRows.length > 0) {
          playBookZoomTransition(goToWorkspace);
        } else {
          obAuthStatus.textContent = 'Signed in — turning to MCP setup…';
          clearTimeout(autoTurnTimer);
          autoTurnTimer = setTimeout(() => {
            if (onboardingOpen && onboardPage === 1) setOnboardPage(2);
          }, 400);
        }
      });
      if (res?.available && !res?.signedIn) {
        obAuthFallback.hidden = true;
        authHandle = res;
      }
    } catch {
      obAuthFallback.hidden = false;
    }
  }

  function closeOnboardingBook(forZoom = false) {
    if (!onboardingOpen) return;
    clearTimeout(autoTurnTimer);
    onboardingOpen = false;
    authHandle?.cleanup?.();
    authHandle = null;
    obBook.classList.remove('is-open');
    onboardEl.hidden = true;
    if (!forZoom) {
      document.body.classList.remove('orbit-onboarding');
    }
  }

  function handleEnterWorkspace(event) {
    if (event) event.preventDefault();
    if (zooming) return;
    if (!isLoggedIn()) {
      void openOnboardingBook();
      return;
    }
    playBookZoomTransition(goToWorkspace);
  }

  function computeTarget(i, elapsed, activeList) {
    const b = books[i];
    const match = isMatch(b.data);
    const activeSlot = activeList.indexOf(i);
    const totalActive = Math.max(1, activeList.length);

    // Intro burst stagger
    const burstDelay = 0.25 + i * 0.07;
    if (!phoneDeck && elapsed < burstDelay && focusedIdx < 0 && !onboardingOpen && !zooming) {
      return { x: W / 2, y: H / 2, z: 0, rx: 0, ry: 0, rz: (i % 2 ? 1 : -1) * 14, s: 0.15, o: 0, open: 0 };
    }

    // Onboarding or Zooming pushes orbiting books outward
    if (onboardingOpen || zooming) {
      const dx = b.p.x - W / 2;
      const dy = b.p.y - H / 2;
      const ang = Math.atan2(dy || (i - 4.5), dx || (i % 2 ? 1 : -1));
      return {
        x: W / 2 + Math.cos(ang) * (W * 0.78),
        y: H / 2 + Math.sin(ang) * (H * 0.78),
        z: -180,
        rx: 0,
        ry: 0,
        rz: (i % 2 ? 1 : -1) * 24,
        s: 0.6,
        o: 0,
        open: 0
      };
    }

    // Focus View layout
    if (focusedIdx >= 0) {
      if (i === focusedIdx) {
        if (focusBox) {
          const fs = Math.max(.01, Math.min(1.25, (focusBox.height - 12) / BH, (focusBox.width - 24) / (2 * BW)));
          const x = focusBox.left + focusBox.width / 2 + (focusCoverOpen ? BW * fs * .44 : 0);
          return { x, y: focusBox.top + focusBox.height / 2, z: 32, rx: 0, ry: 0, rz: 0, s: fs, o: 1, open: focusCoverOpen ? .92 : .06 };
        }
        const fs = Math.min(1.6, (0.56 * H) / BH);
        const fx = Math.max(BW * fs * 1.5 + 30, 0.53 * W - (BW * fs) / 2 - 24);
        return { x: fx, y: 0.5 * H, z: 120, rx: 2, ry: -12, rz: 0, s: fs, o: 1, open: focusCoverOpen ? 0.92 : 0.06 };
      }
      const dx = b.p.x - W / 2;
      const dy = b.p.y - H / 2;
      const ang = Math.atan2(dy || (i - 4.5), dx || (i % 2 ? 1 : -1));
      return {
        x: W / 2 + Math.cos(ang) * (W * 0.72),
        y: H / 2 + Math.sin(ang) * (H * 0.72),
        z: -160,
        rx: 0,
        ry: 0,
        rz: (i % 2 ? 1 : -1) * 26,
        s: 0.65,
        o: 0,
        open: 0
      };
    }

    // Grabbed by pointer
    if (grabbedIdx === i) {
      return {
        x: mx + grabOffX,
        y: my + grabOffY,
        z: 110,
        rx: Math.max(-24, Math.min(24, -ptrVy * 0.55)),
        ry: Math.max(-28, Math.min(28, ptrVx * 0.65)),
        rz: Math.max(-18, Math.min(18, ptrVx * 0.35)),
        s: 1.1,
        o: 1,
        open: 0.04
      };
    }

    // Filtered out
    if (!match) {
      return {
        x: b.p.x,
        y: H + BH * 1.4,
        z: -80,
        rx: 18,
        ry: 0,
        rz: (i % 2 ? 1 : -1) * 20,
        s: 0.75,
        o: 0,
        open: 0
      };
    }

    const nx = mx / Math.max(1, W) - 0.5;
    const ny = my / Math.max(1, H) - 0.5;

    // Grid Mode
    if (layoutMode === 'grid') {
      const cols = Math.min(phoneDeck ? 4 : 5, totalActive);
      const rows = Math.ceil(totalActive / cols);
      const col = activeSlot % cols;
      const row = Math.floor(activeSlot / cols);
      const cellW = Math.min(BW * 1.22, (phoneDeck ? phoneDeck.width - 20 : W - 64) / cols);
      const cellH = Math.min(BH * 1.12, (phoneDeck?.height ?? H * .50) / Math.max(1, rows));
      const startX = (phoneDeck?.x ?? W / 2) - ((cols - 1) * cellW) / 2;
      const startY = (phoneDeck?.y ?? H * .64) - ((rows - 1) * cellH) / 2;
      const scaleGrid = Math.min(0.88, (cellW * 0.80) / BW, (cellH * 0.84) / BH);
      let tx = startX + col * cellW;
      let ty = startY + row * cellH;
      let tz = 0;
      let ts = scaleGrid;
      let trz = ((i % 3) - 1) * 2.5;
      let topen = 0;
      if (hoveredIdx === i) {
        tz = 70;
        ts *= 1.07;
        trz *= 0.45;
        topen = 0.06;
      }
      return { x: tx, y: ty, z: tz, rx: ny * -12, ry: nx * 18, rz: trz, s: ts, o: 1, open: topen };
    }

    // On phones, orbit along a dedicated deck below (or beside) the hero.
    // Keep the path continuous rather than sending covers across the headline.
    if (phoneDeck) {
      const { x, y, width, scale } = phoneDeck;
      const a = (phase + activeSlot / totalActive) * Math.PI * 2;
      const front = Math.cos(a);
      return {
        x: x + Math.sin(a) * (width / 2 - BW * scale * .72 - 9),
        y: y + front * BH * scale * .13,
        z: front * 34,
        rx: 0, ry: -Math.sin(a) * 14, rz: Math.sin(a) * 7,
        s: scale * (.86 + .14 * front),
        o: elapsed < burstDelay ? 0 : 1, open: 0
      };
    }

    // Orbit Mode (Arc-length parameterized superellipse)
    const u = phase + activeSlot / totalActive;
    const pt = pointAtFrac(u);
    let tx = pt.x + nx * -18;
    let ty = pt.y + ny * -14 + Math.sin(elapsed * 1.15 + i * 1.37) * 5;
    let tz = Math.cos(elapsed * 0.8 + i) * 14;
    let ts = 1;
    let trz = Math.sin(elapsed * 0.9 + i * 1.9) * 4.5 + ((i % 2 ? 1 : -1) * 4);
    let trx = ny * -16;
    let try_ = nx * 22;
    let topen = 0;

    // Top clearance under wordmark & search bar
    const cy = H * 0.53;
    const dxCenter = Math.abs(tx - W * 0.5);
    if (dxCenter < 0.2 * W && ty < cy) {
      const clr = Math.cos((dxCenter / (0.2 * W)) * Math.PI * 0.5) * Math.max(0, 1 - ty / cy);
      ty -= clr * (0.17 * H + 0.35 * BH);
      ts *= (1 - 0.25 * clr);
    }

    // Cursor repel inside 1.25 * BW
    const rdx = tx - mx;
    const rdy = ty - my;
    const dist = Math.hypot(rdx, rdy);
    const repelR = 1.25 * BW;
    if (dist > 1 && dist < repelR && hoveredIdx !== i) {
      const push = (1 - dist / repelR) * 28;
      tx += (rdx / dist) * push;
      ty += (rdy / dist) * push;
    }

    if (hoveredIdx === i) {
      tz = 70;
      ts *= 1.07;
      trz *= 0.45;
      topen = 0.06;
    }

    return { x: tx, y: ty, z: tz, rx: trx, ry: try_, rz: trz, s: ts, o: 1, open: topen };
  }

  function tick(now) {
    rafId = requestAnimationFrame(tick);
    if (!mounted || !document.body.classList.contains('orbit-active')) return;

    const dt = Math.min(0.033, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;
    const elapsed = (now - startTime) / 1000;

    if (focusedIdx < 0 && !onboardingOpen && !zooming && layoutMode === 'orbit') {
      phase += (reducedMotion.matches ? 0 : phoneDeck ? 0.014 : 0.035) * dt + phaseV;
      phaseV *= Math.pow(0.93, dt * 60);
    }

    const activeList = activeBooksList();
    // A phone rotation moves the entire rail. Re-anchor it before the next paint
    // rather than animating the old rail through the newly laid out hero.
    const snapDeck = phoneDeckDirty && focusedIdx < 0 && grabbedIdx < 0 && !onboardingOpen && !zooming;
    phoneDeckDirty = false;
    const substeps = 4;
    const h = dt / substeps;

    for (let i = 0; i < books.length; i++) {
      const b = books[i];
      const target = computeTarget(i, elapsed, activeList);
      if (snapDeck) {
        for (const key of SPRING_KEYS) {
          if (key !== 'o') b.p[key] = target[key];
          b.v[key] = 0;
        }
      }

      for (let step = 0; step < substeps; step++) {
        for (let kIdx = 0; kIdx < SPRING_KEYS.length; kIdx++) {
          const k = SPRING_KEYS[kIdx];
          const acc = STIFFNESS[k] * (target[k] - b.p[k]) - DAMPING[k] * b.v[k];
          b.v[k] += acc * h;
          b.p[k] += b.v[k] * h;
        }
      }

      const { x, y, z, rx, ry, rz, s, o, open } = b.p;
      b.el.style.transform = `translate3d(${(x - BW / 2).toFixed(2)}px, ${(y - BH / 2).toFixed(2)}px, ${z.toFixed(2)}px) rotateZ(${rz.toFixed(2)}deg) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) scale(${s.toFixed(4)})`;
      b.el.style.opacity = Math.max(0, Math.min(1, o)).toFixed(3);
      b.el.style.zIndex = String(Math.round(500 + z));
      b.el.style.pointerEvents = o > 0.15 && !onboardingOpen && !zooming ? 'auto' : 'none';
      b.el.style.setProperty('--open', Math.max(0, Math.min(1, open)).toFixed(4));
      b.el.style.setProperty('--gx', (ry / 22).toFixed(3));

      const shX = 8 + Math.max(0, z) * 0.11;
      const shY = 14 + Math.max(0, z) * 0.15;
      const shAlpha = Math.max(0, Math.min(1, o * (1 - Math.max(0, z) / 380)));
      b.shadow.style.transform = `translate3d(${(x - BW / 2 + shX).toFixed(2)}px, ${(y - BH / 2 + shY).toFixed(2)}px, 0px) rotateZ(${rz.toFixed(2)}deg) scale(${(s * (1 + Math.max(0, z) * 0.0005)).toFixed(4)})`;
      b.shadow.style.opacity = shAlpha.toFixed(3);
    }

    if (hoveredIdx >= 0 && focusedIdx < 0 && grabbedIdx < 0 && !onboardingOpen && !zooming) {
      const hb = books[hoveredIdx];
      tooltip.style.left = hb.p.x.toFixed(1) + 'px';
      tooltip.style.top = (hb.p.y - (BH * hb.p.s) / 2 - 12).toFixed(1) + 'px';
    }
  }

  function renderSearchDropdown(query) {
    const q = query.trim().toLowerCase();
    if (!q) {
      searchResults.hidden = true;
      searchResults.textContent = '';
      return;
    }
    const matches = books.filter(b =>
      b.data.title.toLowerCase().includes(q) ||
      b.data.domain.toLowerCase().includes(q) ||
      b.data.category.toLowerCase().includes(q)
    ).slice(0, 6);

    searchResults.textContent = '';
    if (!matches.length) {
      searchResults.append(el('div', { className: 'orbit-search-item' }, [
        el('span', { text: 'No matching notebooks' })
      ]));
      searchResults.hidden = false;
      return;
    }
    for (const b of matches) {
      const titleSpan = el('span');
      const rawTitle = b.data.title;
      const idx = rawTitle.toLowerCase().indexOf(q);
      if (idx >= 0) {
        titleSpan.append(
          document.createTextNode(rawTitle.slice(0, idx)),
          el('mark', { className: 'orbit-hl', text: rawTitle.slice(idx, idx + q.length) }),
          document.createTextNode(rawTitle.slice(idx + q.length))
        );
      } else {
        titleSpan.textContent = rawTitle;
      }
      const btn = el('button', { className: 'orbit-search-item', type: 'button' }, [
        titleSpan,
        el('small', { text: `${b.data.category} · ${b.data.domain}` })
      ]);
      btn.addEventListener('click', () => {
        searchResults.hidden = true;
        searchInput.value = '';
        activateBook(b.index);
      });
      searchResults.append(btn);
    }
    searchResults.hidden = false;
  }

  // Stage & global pointer handlers
  stage.addEventListener('pointerdown', event => {
    if (activePointerId !== null || onboardingOpen || zooming) return;
    if (focusedIdx >= 0) {
      if (!event.target.closest('.book') && !event.target.closest('.orbit-focus-panel')) closeFocus();
      return;
    }
    if (event.button === 0 && !event.target.closest('.book') && layoutMode === 'orbit') {
      activePointerId = event.pointerId;
      bgDragging = true;
      bgLastX = event.clientX;
    }
  });

  window.addEventListener('pointermove', event => {
    mx = event.clientX;
    my = event.clientY;
    if (event.pointerId !== activePointerId) return;
    if (grabbedIdx >= 0) {
      const now = performance.now();
      const dtp = Math.max(4, now - lastPtrT);
      ptrVx = (event.clientX - lastPtrX) / dtp * 16;
      ptrVy = (event.clientY - lastPtrY) / dtp * 16;
      lastPtrX = event.clientX;
      lastPtrY = event.clientY;
      lastPtrT = now;
      if (Math.hypot(event.clientX - grabStartX, event.clientY - grabStartY) >= 6) {
        grabMoved = true;
      }
    } else if (bgDragging) {
      const dx = event.clientX - bgLastX;
      bgLastX = event.clientX;
      phaseV += dx * 0.00045;
    }
  }, { passive: true });

  function finishOrbitPointer(pointerId, cancelled = false) {
    if (activePointerId === null || pointerId !== activePointerId) return;
    activePointerId = null;
    bgDragging = false;
    if (grabbedIdx < 0) return;
    const idx = grabbedIdx;
    const b = books[idx];
    b.el.classList.remove('is-grabbed');
    grabbedIdx = -1;
    if (cancelled) return;
    if (!grabMoved) {
      activateBook(idx);
    } else {
      b.v.x += ptrVx * 60;
      b.v.y += ptrVy * 60;
      showToast(THROW_TOASTS[throwToastIdx % THROW_TOASTS.length]);
      throwToastIdx++;
    }
  }
  window.addEventListener('pointerup', event => finishOrbitPointer(event.pointerId));
  window.addEventListener('pointercancel', event => finishOrbitPointer(event.pointerId, true));
  window.addEventListener('lostpointercapture', event => finishOrbitPointer(event.pointerId, true));

  stage.addEventListener('wheel', event => {
    if (!mounted || focusedIdx >= 0 || onboardingOpen || zooming || layoutMode !== 'orbit') return;
    const delta = Math.abs(event.deltaY) > Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (!delta) return;
    event.preventDefault();
    phaseV += delta * 0.00009;
  }, { passive: false });

  // UI listeners
  for (const chip of filterChips) chip.addEventListener('click', () => toggleFilter({ cat: chip.dataset.orbitCat }));
  for (const btn of modeBtns) btn.addEventListener('click', () => setLayoutMode(btn.dataset.orbitMode));
  miniBookBtn.addEventListener('click', shuffleBooks);
  focusClose.addEventListener('click', closeFocus);
  focusPrev.addEventListener('click', () => stepFocus(-1));
  focusNext.addEventListener('click', () => stepFocus(1));
  focusToggleCover.addEventListener('click', () => { if (focusedIdx >= 0) focusCoverOpen = !focusCoverOpen; });

  ctaLink.addEventListener('click', handleEnterWorkspace);
  tryWorkspaceLink.addEventListener('click', handleEnterWorkspace);

  acctBtn.addEventListener('click', event => {
    event.stopPropagation();
    setAcctMenuOpen(acctMenu.hidden);
  });
  acctSignInBtn.addEventListener('click', () => {
    setAcctMenuOpen(false);
    void openOnboardingBook();
  });
  acctShelfBtn.addEventListener('click', event => {
    setAcctMenuOpen(false);
    handleEnterWorkspace(event);
  });
  acctSettingsBtn.addEventListener('click', () => {
    setAcctMenuOpen(false);
    openSettings?.();
  });
  acctSignOutBtn.addEventListener('click', async () => {
    setAcctMenuOpen(false);
    await signOut?.();
    syncAccountUi();
    showToast('Signed out');
  });

  // Onboarding book listeners
  obClose.addEventListener('click', () => closeOnboardingBook(false));
  obGuestSkip.addEventListener('click', () => setOnboardPage(2));
  obP2Back.addEventListener('click', () => setOnboardPage(1));
  obP2Next.addEventListener('click', () => setOnboardPage(3));
  obP3Back.addEventListener('click', () => setOnboardPage(2));
  obP3Skip.addEventListener('click', () => playBookZoomTransition(goToWorkspace));

  let copyResetTimer = 0;
  obCopyMcp.addEventListener('click', async () => {
    const text = obMcpCode.textContent;
    clearTimeout(copyResetTimer);
    try {
      await navigator.clipboard.writeText(text);
      obCopyMcp.textContent = 'Copied!';
      obMcpStatus.textContent = 'Copied to clipboard';
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.append(ta);
      ta.select();
      try {
        document.execCommand('copy');
        obCopyMcp.textContent = 'Copied!';
        obMcpStatus.textContent = 'Copied to clipboard';
      } catch {
        obMcpStatus.textContent = 'Select & copy snippet';
      }
      ta.remove();
    }
    copyResetTimer = setTimeout(() => { obCopyMcp.textContent = 'Copy Config'; }, 2000);
  });

  obVerifyMcp.addEventListener('click', async () => {
    if (obVerifyMcp.disabled) return;
    clearTimeout(autoTurnTimer);
    obVerifyMcp.disabled = true;
    obMcpStatus.textContent = 'Checking…';
    obMcpStatus.classList.remove('is-verified');
    obVerifyMcp.classList.remove('is-verified');
    let ok = false;
    try {
      ok = await verifyMcp();
    } catch {
      ok = false;
    }
    if (ok) {
      obVerifyMcp.textContent = 'Verified ✓';
      obVerifyMcp.classList.add('is-verified');
      obMcpStatus.textContent = 'Ready · Verified';
      obMcpStatus.classList.add('is-verified');
      autoTurnTimer = setTimeout(() => {
        obVerifyMcp.disabled = false;
        obVerifyMcp.textContent = 'Verify MCP';
        if (onboardingOpen && onboardPage === 2) setOnboardPage(3);
      }, 450);
    } else {
      obVerifyMcp.disabled = false;
      obMcpStatus.textContent = 'MCP endpoint unreachable';
    }
  });

  obNbForm.addEventListener('change', event => {
    if (event.target.name === 'obSource') syncOnboardSourcePanels();
    else if (event.target === obNbFile) {
      obSelectedFile = obNbFile.files?.[0] || null;
      obNbFilename.textContent = obSelectedFile ? obSelectedFile.name : 'Choose HTML, asset, or screenshot…';
      obNbError.textContent = '';
    }
  });

  obNbPort.addEventListener('input', syncOnboardSourcePanels);
  for (const chip of obPortChips) {
    chip.addEventListener('click', () => {
      obNbPort.value = chip.dataset.obPort;
      syncOnboardSourcePanels();
    });
  }

  obNbForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (obP3Submit.disabled) return;
    obNbError.textContent = '';
    const title = obNbTitle.value.trim();
    const source = obNbForm.elements.obSource.value;
    const url = obNbUrl.value.trim();
    const port = obNbPort.value.trim();
    const fileName = obSelectedFile?.name || '';
    const mode = obNbForm.elements.obMode.value;
    const groupId = obNbGroup?.value || null;

    if (!title) {
      obNbError.textContent = 'Enter a site title (or use Skip to Workspace).';
      obNbTitle.focus();
      return;
    }
    obP3Submit.disabled = true;
    obP3Submit.textContent = 'Creating Notebook…';
    try {
      await createNotebook({ title, source, url, port, fileName, mode, groupId });
      playBookZoomTransition(goToWorkspace, {
        title,
        sub: `${mode} · OPENING WORKSPACE`
      });
    } catch (error) {
      obNbError.textContent = error?.message || 'Could not create notebook.';
      obP3Submit.disabled = false;
      obP3Submit.textContent = 'Create & Enter Workspace →';
    }
  });

  searchInput.addEventListener('input', () => renderSearchDropdown(searchInput.value));
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('.orbit-search-wrap')) searchResults.hidden = true;
    if (!acctMenu.hidden && !event.target.closest('.orbit-acct-wrap')) {
      setAcctMenuOpen(false);
      if (event.target.closest('.book') || event.target === stage) {
        event.stopPropagation();
      }
    }
  }, { capture: true });

  window.addEventListener('keydown', event => {
    if (!mounted || !document.body.classList.contains('orbit-active')) return;
    const activeTag = document.activeElement?.tagName;
    if (event.key === '/' && !onboardingOpen && activeTag !== 'INPUT' && activeTag !== 'TEXTAREA') {
      event.preventDefault();
      searchInput.focus();
      return;
    }
    if (event.key === 'Escape') {
      if (!acctMenu.hidden) {
        const focusInside = acctMenu.contains(document.activeElement);
        setAcctMenuOpen(false);
        if (focusInside) acctBtn.focus();
        return;
      }
      if (!searchResults.hidden) { searchResults.hidden = true; searchInput.blur(); return; }
      if (onboardingOpen) { closeOnboardingBook(false); return; }
      if (focusedIdx >= 0) { closeFocus(); return; }
    }
    if (focusedIdx >= 0 && !onboardingOpen) {
      if (event.key === 'ArrowLeft') { event.preventDefault(); stepFocus(-1); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); stepFocus(1); }
    }
  });

  window.addEventListener('pageshow', () => {
    zooming = false;
    zoomPortal.hidden = true;
    document.body.classList.remove('orbit-zooming');
    if (onboardingOpen) closeOnboardingBook(false);
  });

  window.addEventListener('resize', measure);
  const deckResizeObserver = new ResizeObserver(() => { if (mounted) measure(); });
  deckResizeObserver.observe(heroContent);
  deckResizeObserver.observe(topbar);
  new ResizeObserver(measureFocusPreview).observe(focusPreview);

  function setUserNotebooks(rows) {
    userRows = Array.isArray(rows) ? rows.slice() : [];
    myShelfCount.textContent = String(userRows.length);
    syncAccountUi();

    if (userRows.length <= 2) {
      if (activeDatasetMode !== 'demo' || books.length === 0) {
        activeDatasetMode = 'demo';
        buildBooksDom(DEMO_BOOKS, books.length > 0);
      }
      syncOrbitGroupFilters();
      return;
    }

    activeDatasetMode = 'user';
    const groups = loadGroups();
    const subset = userRows.length > 10 ? sampleTen(userRows) : userRows;
    const mapped = subset.map((r, i) => mapUserNotebook(r, i, groups));
    buildBooksDom(mapped, books.length > 0);
    syncOrbitGroupFilters();
  }

  window.addEventListener('sitenote:groups-changed', () => {
    if (activeDatasetMode === 'user') setUserNotebooks(userRows);
    else syncOrbitGroupFilters();
    if (obNbGroup) {
      const prev = obNbGroup.value;
      const groups = loadGroups();
      obNbGroup.replaceChildren(el('option', { value: '', text: 'None' }));
      for (const g of groups) obNbGroup.append(el('option', { value: g.id, text: g.name }));
      obNbGroup.value = groups.some(g => g.id === prev) ? prev : '';
    }
  });

  buildBooksDom(DEMO_BOOKS, false);
  syncOrbitGroupFilters();
  syncAccountUi();
  measure();

  function startDuringReveal() {
    rafId = requestAnimationFrame(now => {
      startTime = lastNow = now;
      tick(now);
      stage.classList.remove('orbit-stage-awaiting-page');
    });
  }

  return {
    setUserNotebooks,
    syncAccount: syncAccountUi,
    openOnboarding: openOnboardingBook,
    mount() {
      syncAccountUi();
      if (!mounted) {
        mounted = true;
        lastNow = performance.now();
        startTime = lastNow;
        const boot = document.querySelector('#sn-boot:not([hidden])');
        if (boot) {
          stage.classList.add('orbit-stage-awaiting-page');
          window.addEventListener('sitenote:revealing', startDuringReveal, { once: true });
        } else rafId = requestAnimationFrame(tick);
        clearInterval(miniFlipTimer);
        miniFlipTimer = setInterval(() => {
          miniBookBtn.classList.toggle('is-flipped');
        }, 2600);
      }
      measure();
    },
    unmount() {
      mounted = false;
      finishOrbitPointer(activePointerId, true);
      cancelAnimationFrame(rafId);
      window.removeEventListener('sitenote:revealing', startDuringReveal);
      stage.classList.remove('orbit-stage-awaiting-page');
      clearInterval(miniFlipTimer);
      clearTimeout(focusTimer);
      closeFocus();
      closeOnboardingBook(false);
      setAcctMenuOpen(false);
    }
  };
}
