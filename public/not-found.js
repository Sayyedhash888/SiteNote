import * as THREE from '/vendor/three-r160.mjs';
import { RoomEnvironment } from '/vendor/three-r160.mjs';

const COVER_PALETTE = [
  { bg: '#1F3FB0', ink: '#F4F2ED', muted: 'rgba(244,242,237,.74)', accent: '#F5E72D', spine: 0x163191 },
  { bg: '#141414', ink: '#F4F2ED', muted: 'rgba(244,242,237,.72)', accent: '#C9B8EE', spine: 0x0a0a0a },
  { bg: '#1F4A3A', ink: '#EFE6D4', muted: 'rgba(239,230,212,.76)', accent: '#F5E72D', spine: 0x163629 },
  { bg: '#ECEBE6', ink: '#141414', muted: '#6D6A63',               accent: '#1F3FB0', spine: 0xd8d5cc },
  { bg: '#7893A3', ink: '#F4F2ED', muted: 'rgba(244,242,237,.78)', accent: '#021F42', spine: 0x5c7584 },
  { bg: '#C9B8EE', ink: '#141414', muted: 'rgba(20,20,20,.68)',    accent: '#1F3FB0', spine: 0xa995d8 },
  { bg: '#021F42', ink: '#F4F2ED', muted: 'rgba(244,242,237,.76)', accent: '#F5E72D', spine: 0x01152e },
  { bg: '#5B2333', ink: '#F4F2ED', muted: 'rgba(244,242,237,.74)', accent: '#C9B8EE', spine: 0x421724 },
  { bg: '#F5E72D', ink: '#141414', muted: 'rgba(20,20,20,.72)',    accent: '#141414', spine: 0xd6c61b }
];

const VOLUMES = [
  {
    id: 'readme',
    title: 'README.md',
    tag: 'DOCS',
    pages: [
      {
        heading: 'SiteNote Overview',
        body: [
          'SiteNote is a shared review notebook where website previews, pinned visual annotations, and AI-ready diffs live in one place.',
          'Rather than pasting screenshots across chat threads, every mark stays anchored to its live DOM target, scroll coordinate, and page route.'
        ]
      },
      {
        heading: 'Zephyr — Client Mode',
        body: [
          'Zephyr creates a collaborative review notebook with an invite link for clients and stakeholders.',
          'Reviewers click any element in the live preview, draw shapes or text pins, and sign off directly with name attribution and live presence.'
        ]
      },
      {
        heading: 'Slate — Solo Audit Mode',
        body: [
          'Slate is built for private design QA, responsive checks, and fast self-reviews before handing feedback to a coding agent.',
          'Your notes remain private to you while still streaming structured evidence to your local MCP client.'
        ]
      },
      {
        heading: 'Localhost Bridge & Live Previews',
        body: [
          'Connect a running dev server (Vite, Next.js, Astro, Express) or a local static folder without deploying first.',
          'The WebSocket bridge relays assets inside a sandboxed preview origin, rewrites root-relative routes cleanly, and strips restrictive framing headers.'
        ]
      },
      {
        heading: 'MCP Server Integration',
        body: [
          'SiteNote exposes a Streamable HTTP MCP endpoint (/mcp) so agents can fetch open visual feedback, claim durable inbox leases, and submit verified after-screenshots.',
          'Open Settings on `/` or `/workspace` to copy your ready-to-paste mcpServers JSON snippet.'
        ],
        code: '{\n  "mcpServers": {\n    "sitenote": { "type": "http", "url": "https://sitenote.dpdns.org/mcp" }\n  }\n}'
      },
      {
        heading: 'Architecture & Stack',
        body: [
          'Built with vanilla ES modules in the browser, Node + Express 5 + WebSockets for local development, and Cloudflare Workers + Durable Objects + R2 in production.',
          'CSS 3D transforms and requestAnimationFrame springs power the `/` Orbit Entrance and `/workspace` 3D Archival Shelf without heavyweight UI runtime bloat.'
        ]
      },
      {
        heading: 'Quick Start',
        bullets: [
          'Open `/` for the interactive 3D orbit showcase or `/workspace` for your 3D notebook archive.',
          'Start any site via Live URL, Localhost port, or Local File.',
          'Pin elements on the canvas and hand them straight to your coding agent via MCP.'
        ]
      }
    ]
  },
  {
    id: 'privacy',
    title: 'Privacy Policy',
    tag: 'LEGAL',
    pages: [
      {
        heading: 'Local-First Workspace Storage',
        body: [
          'When reviewing locally without signing in, notebook references, canvas drafts, and default settings remain in your browser storage on this device.',
          'SiteNote does not run third-party ad trackers, behavioral analytics scripts, or cross-site pixels.'
        ]
      },
      {
        heading: 'Local Bridge Isolation',
        body: [
          'Localhost bridges proxy only HTTP requests needed for the active preview session through an opaque sandboxed origin.',
          'Authorization headers and ambient browser cookies are stripped before requests reach your local development server.'
        ]
      },
      {
        heading: 'Shared Links & Deletion',
        body: [
          'Zephyr client links expire cleanly and can be revoked or rotated at any time from Settings.',
          'Deleting a notebook from `/workspace` removes its index entry, stored notes, and snapshots permanently.'
        ]
      }
    ]
  },
  {
    id: 'mcp-guide',
    title: 'MCP Field Guide',
    tag: 'GUIDE',
    pages: [
      {
        heading: 'Connecting an Agent',
        body: [
          'Configure your MCP client with your SiteNote `/mcp` URL and personal API token or notebook developer key.',
          'Once connected, SiteNote displays MCP Connected status directly in the notebook top bar.'
        ]
      },
      {
        heading: 'Inbox & Lease Locking',
        body: [
          'Agents list queued visual annotations via get_ai_inbox and acquire a lease with claim_note so concurrent workers never collide on the same fix.',
          'Each claimed note preserves its version counter to prevent stale overwrites.'
        ]
      },
      {
        heading: 'Anchored DOM Evidence',
        body: [
          'Alongside WebP snapshots, SiteNote records normalized DOM selectors, bounding boxes, and fuzzy text witnesses.',
          'After an edit, SiteNote re-locates the element live and computes visual diffs before presenting the fix.'
        ]
      },
      {
        heading: 'Verification Loop',
        body: [
          'Submitted fixes remain staged until reviewed against the before/after comparison dialog.',
          'Approved items resolve cleanly while disputed fixes stay open for another pass.'
        ]
      }
    ]
  },
  {
    id: 'tips',
    title: 'Review Tips & Shortcuts',
    tag: 'TIPS',
    pages: [
      {
        heading: 'Sharper Visual Notes',
        bullets: [
          'Use Browse mode to navigate to exact subpages and interactive hover states before dropping a pin.',
          'Anchor pins directly onto the offending typography, spacing, or button container rather than empty margins.',
          'Switch between desktop and narrow viewports to verify text wrapping early.'
        ]
      },
      {
        heading: 'SiteNote Navigation Shortcuts',
        bullets: [
          'Press `/` on the `/` Orbit page to jump straight into notebook search.',
          'Use `ArrowLeft` and `ArrowRight` on `/workspace` to glide along the 3D spine shelf, and `Enter` to open the active tape.',
          'Press `Esc` inside any modal, book reader, or sheet to close cleanly.'
        ]
      },
      {
        heading: 'Fast Localhost Wiring',
        body: [
          'When starting a localhost notebook in `/workspace`, pick quick ports (3000, 5173, 8080, 4321) or enter any custom dev server port.',
          'Local navigation inside proxied iframes stays wrapped inside `/preview/<id>/...` across subpages and SPA routes.'
        ]
      }
    ]
  },
  {
    id: 'facts',
    title: 'Lost in the Stacks',
    tag: 'FACTS',
    pages: [
      {
        heading: 'The Myth of CERN Room 404',
        body: [
          'Urban legend claims HTTP 404 was named after a fourth-floor office at CERN where the World Wide Web database lived.',
          'In reality, CERN offices never had a Room 404; HTTP status codes simply assigned 4xx to client errors starting cleanly at 400.'
        ]
      },
      {
        heading: 'Why 2:3 Covers Feel Balanced',
        body: [
          'Classic trade paperbacks and editorial posters gravitate toward 2:3 or ISO A-series ratios because vertical rhythm leaves room for masthead, plate, and colophon.',
          'In 3D perspective, slightly glossy clearcoat highlights on spines signal physical weight even against a pitch-black void.'
        ]
      },
      {
        heading: 'Paper Size Ingenuity',
        body: [
          'An ISO A4 sheet (aspect ratio 1 : √2) retains the exact same proportions when cut in half cleanly into A5.',
          'Eighteenth-century mathematician Georg Christoph Lichtenberg noted that single property in 1786 long before international print standards.'
        ]
      },
      {
        heading: 'You Found the Dark Stacks',
        body: [
          'Only missing routes lead down into this shelf. Every volume here can be flipped page by page, or you can head straight back to `/` or `/workspace`.'
        ]
      }
    ]
  },
  {
    id: 'changelog',
    title: 'Changelog & Credits',
    tag: 'NOTES',
    pages: [
      {
        heading: 'SiteNote v0.4.7 Highlights',
        bullets: [
          'Interactive 3D Orbit Entrance on `/` paired with the tactile 3D Archival Shelf on `/workspace`.',
          'Shared deterministic 8-color archival palette synced across `/` and `/workspace`.',
          'Monochrome 3-page 3D onboarding flow with auto-advance on auth and MCP verification.'
        ]
      },
      {
        heading: 'Engineering & Credits',
        body: [
          'Built with vanilla JS/TS physics, CSS 3D preserve-3d sheets, Three.js WebGL stacks, Esbuild bundling, and Cloudflare Durable Objects.',
          'Thank you for inspecting the stacks — jump back home or open your workspace whenever you are ready.'
        ]
      }
    ]
  }
];

function wrapTextLines(ctx, text, maxWidth, maxLines = 4) {
  const words = text.split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
      if (lines.length === maxLines) break;
    } else {
      line = test;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines;
}

function createPageEdgeTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#efe7d6';
  ctx.fillRect(0, 0, c.width, c.height);
  for (let x = 0; x < c.width; x += 4) {
    ctx.fillStyle = x % 8 === 0 ? 'rgba(20,16,10,0.08)' : 'rgba(255,255,255,0.22)';
    ctx.fillRect(x, 0, 1.5, c.height);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBookCoverTexture(volume, pal, variantIdx) {
  const w = 512;
  const h = 768;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');

  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle paper texture flecks
  ctx.fillStyle = 'rgba(255,255,255,0.025)';
  for (let i = 0; i < 400; i++) {
    ctx.fillRect((i * 73) % w, (i * 139) % h, 2, 2);
  }

  // Outer editorial hairline frame
  ctx.strokeStyle = pal.muted;
  ctx.lineWidth = 2;
  ctx.strokeRect(28, 28, w - 56, h - 56);

  // Category tag & page count header
  ctx.fillStyle = pal.muted;
  ctx.font = '600 18px "Inter Tight", Inter, sans-serif';
  ctx.textBaseline = 'top';
  ctx.fillText(volume.tag, 48, 52);

  const countText = `${volume.pages.length} PAGES`;
  const countW = ctx.measureText(countText).width;
  ctx.fillText(countText, w - 48 - countW, 52);

  ctx.strokeStyle = pal.muted;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(48, 88);
  ctx.lineTo(w - 48, 88);
  ctx.stroke();

  // Minimal Bauhaus / grid motif
  const artY = 128;
  const artH = 290;
  const artW = w - 96;
  ctx.strokeStyle = pal.muted;
  ctx.lineWidth = 2;
  ctx.strokeRect(48, artY, artW, artH);

  const motif = variantIdx % 3;
  if (motif === 0) {
    // 2x2 grid + accent quad + pin circle
    ctx.beginPath();
    ctx.moveTo(48 + artW / 2, artY);
    ctx.lineTo(48 + artW / 2, artY + artH);
    ctx.moveTo(48, artY + artH / 2);
    ctx.lineTo(48 + artW, artY + artH / 2);
    ctx.stroke();
    ctx.fillStyle = pal.accent;
    ctx.fillRect(48 + artW / 2 + 1, artY + 1, artW / 2 - 2, artH / 2 - 2);
    ctx.beginPath();
    ctx.arc(48 + artW * 0.74, artY + artH * 0.75, 20, 0, Math.PI * 2);
    ctx.fill();
  } else if (motif === 1) {
    // Concentric geometric rings + vertical spine rule
    ctx.fillStyle = pal.accent;
    ctx.beginPath();
    ctx.arc(w / 2, artY + artH / 2, 74, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = pal.ink;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(w / 2, artY + artH / 2, 114, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    // Stepped geometric bars
    const bars = 4;
    for (let b = 0; b < bars; b++) {
      ctx.fillStyle = b === 1 ? pal.accent : pal.ink;
      ctx.fillRect(72, artY + 38 + b * 54, artW - 48 - b * 46, 22);
    }
  }

  // Title typography
  ctx.fillStyle = pal.ink;
  ctx.font = '700 48px "Inter Tight", Inter, sans-serif';
  const lines = wrapTextLines(ctx, volume.title, w - 96, 3);
  const startY = 468;
  lines.forEach((ln, idx) => {
    ctx.fillText(ln, 48, startY + idx * 54);
  });

  // Footer rule
  ctx.strokeStyle = pal.muted;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(48, h - 92);
  ctx.lineTo(w - 48, h - 92);
  ctx.stroke();

  ctx.fillStyle = pal.muted;
  ctx.font = '600 15px "Inter Tight", Inter, sans-serif';
  ctx.fillText('SITENOTE STACKS', 48, h - 70);
  const openLbl = 'READ →';
  ctx.fillText(openLbl, w - 48 - ctx.measureText(openLbl).width, h - 70);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function buildVolumePool(count) {
  const pool = [];
  for (let i = 0; i < count; i++) {
    pool.push(VOLUMES[i % VOLUMES.length]);
  }
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool;
}

// BoxGeometry splits +X, -X, +Y, -Y, +Z, -Z into six draws. Each
// book has only three opaque surfaces; keep its vertices, UVs and triangles
// intact, and index the existing faces together by their actual material.
function createBookGeometry() {
  const box = new THREE.BoxGeometry(1, 1.5, 0.2);
  const faces = box.groups.slice();
  const source = box.index.array;
  const indices = [];
  box.clearGroups();
  [[0, 2, 3], [1, 5], [4]].forEach((sides, material) => {
    const start = indices.length;
    for (const side of sides) {
      const face = faces[side];
      indices.push(...source.subarray(face.start, face.start + face.count));
    }
    box.addGroup(start, indices.length - start, material);
  });
  box.setIndex(indices);
  return box;
}

function init404Scene() {
  const canvas = document.getElementById('nf-canvas');
  const wordmark = document.getElementById('nf-wordmark');
  if (wordmark && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    wordmark.animate([
      { filter: 'blur(14px)', opacity: 0, transform: 'scale(1.03)' },
      { filter: 'blur(0px)',  opacity: 1, transform: 'scale(1)' }
    ], {
      duration: 1400,
      delay: 150,
      easing: 'cubic-bezier(.16, 1, .3, 1)',
      fill: 'both'
    });
  }

  // Reader overlay elements & state
  const readerEl = document.getElementById('nf-reader');
  const readerClose = document.getElementById('nf-reader-close');
  const readerBook = document.getElementById('nf-book');
  const readerPages = document.getElementById('nf-pages');
  const readerCovKicker = document.getElementById('nf-cov-kicker');
  const readerTitle = document.getElementById('nf-reader-title');
  const readerExTitle = document.getElementById('nf-ex-title');
  const readerExPages = document.getElementById('nf-ex-pages');

  let readerOpen = false;
  let activeVolume = null;
  let currentPageIdx = 0;
  let sheetNodes = [];

  function setReaderPage(idx) {
    if (!activeVolume) return;
    const total = activeVolume.pages.length;
    currentPageIdx = Math.max(0, Math.min(total - 1, idx));
    for (let i = 0; i < sheetNodes.length; i++) {
      const sheet = sheetNodes[i];
      if (i < currentPageIdx) {
        sheet.dataset.pos = 'turned';
        sheet.style.transform = `rotateY(-180deg) translateZ(${-(i + 1) * 2}px)`;
        sheet.style.zIndex = String(i + 2);
        sheet.setAttribute('aria-hidden', 'true');
        sheet.inert = true;
      } else if (i === currentPageIdx) {
        sheet.dataset.pos = 'front';
        sheet.style.transform = `translateZ(${(total - i) * 2 + 4}px) rotateY(0deg)`;
        sheet.style.zIndex = String(20 + total);
        sheet.setAttribute('aria-hidden', 'false');
        sheet.inert = false;
      } else {
        sheet.dataset.pos = 'under';
        sheet.style.transform = `translateZ(${(total - i) * 2}px) rotateY(0deg)`;
        sheet.style.zIndex = String(5 + (total - i));
        sheet.setAttribute('aria-hidden', 'true');
        sheet.inert = true;
      }
    }
  }

  function openReader(volume) {
    activeVolume = volume;
    readerOpen = true;
    const total = volume.pages.length;
    readerCovKicker.textContent = `SITENOTE · ${volume.tag}`;
    readerTitle.textContent = volume.title;
    readerExTitle.textContent = volume.title;
    readerExPages.textContent = `${total} PAGES`;

    readerPages.textContent = '';
    sheetNodes = [];
    volume.pages.forEach((pg, i) => {
      const sheet = document.createElement('div');
      sheet.className = 'nf-sheet';
      sheet.dataset.page = String(i + 1);

      const front = document.createElement('div');
      front.className = 'nf-face nf-face-front';

      const head = document.createElement('div');
      head.className = 'nf-head';
      const counter = document.createElement('span');
      counter.textContent = `${String(i + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')}`;
      const tag = document.createElement('span');
      tag.className = 'nf-page-kicker';
      tag.textContent = `${volume.tag} · ${volume.title.toUpperCase()}`;
      head.append(counter, tag);

      const h2 = document.createElement('h2');
      h2.className = 'nf-page-title';
      h2.textContent = pg.heading;

      const body = document.createElement('div');
      body.className = 'nf-page-body';
      if (Array.isArray(pg.body)) {
        for (const para of pg.body) {
          const p = document.createElement('p');
          p.textContent = para;
          body.append(p);
        }
      }
      if (Array.isArray(pg.bullets)) {
        const ul = document.createElement('ul');
        ul.className = 'nf-page-list';
        for (const item of pg.bullets) {
          const li = document.createElement('li');
          li.textContent = item;
          ul.append(li);
        }
        body.append(ul);
      }
      if (pg.code) {
        const pre = document.createElement('pre');
        pre.className = 'nf-page-code';
        pre.textContent = pg.code;
        body.append(pre);
      }

      const foot = document.createElement('div');
      foot.className = 'nf-foot';
      const prevBtn = document.createElement('button');
      prevBtn.type = 'button';
      prevBtn.className = 'nf-btn-prev';
      prevBtn.textContent = '← Prev';
      prevBtn.disabled = i === 0;
      prevBtn.addEventListener('click', () => setReaderPage(currentPageIdx - 1));

      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      const isLast = i === total - 1;
      nextBtn.className = isLast ? 'nf-btn-next is-outline' : 'nf-btn-next';
      nextBtn.textContent = isLast ? 'Close Book' : 'Next →';
      nextBtn.addEventListener('click', () => {
        if (isLast) closeReader();
        else setReaderPage(currentPageIdx + 1);
      });
      foot.append(prevBtn, nextBtn);

      front.append(head, h2, body, foot);

      const back = document.createElement('div');
      back.className = 'nf-face nf-face-back';
      back.setAttribute('aria-hidden', 'true');
      const stamp = document.createElement('div');
      stamp.className = 'nf-back-stamp';
      const sNum = document.createElement('span');
      sNum.textContent = `${String(i + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')}`;
      const sTit = document.createElement('strong');
      sTit.textContent = volume.title;
      stamp.append(sNum, sTit);
      back.append(stamp);

      sheet.append(front, back);
      readerPages.append(sheet);
      sheetNodes.push(sheet);
    });

    readerBook.classList.remove('is-open');
    setReaderPage(0);
    readerEl.hidden = false;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (readerOpen) readerBook.classList.add('is-open');
      });
    });
  }

  function closeReader() {
    if (!readerOpen) return;
    readerOpen = false;
    readerBook.classList.remove('is-open');
    readerEl.hidden = true;
  }

  readerClose.addEventListener('click', closeReader);
  readerEl.addEventListener('click', event => {
    if (event.target === readerEl || event.target.classList.contains('nf-reader-stage')) closeReader();
  });
  window.addEventListener('keydown', event => {
    if (!readerOpen) return;
    if (event.key === 'Escape') { closeReader(); return; }
    if (event.key === 'ArrowRight') setReaderPage(currentPageIdx + 1);
    else if (event.key === 'ArrowLeft') setReaderPage(currentPageIdx - 1);
  });

  // Three.js r160 Setup
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = envRT.texture;
  if ('environmentIntensity' in scene) scene.environmentIntensity = 0.55;

  const keyLight = new THREE.DirectionalLight(0xfff3e4, 2.4);
  keyLight.position.set(-4, 6, 6);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0xbfd2ff, 1.1);
  rimLight.position.set(6, 3, -4);
  scene.add(rimLight);

  const ambientLight = new THREE.AmbientLight(0xffffff, 0.12);
  scene.add(ambientLight);

  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
  const nearEye = new THREE.Vector3(3.6, 2.15, 7.4), wideEye = new THREE.Vector3(-3.6, 1.2, 23);
  const nearAim = new THREE.Vector3(-1.4, .05, -.6), wideAim = new THREE.Vector3(-5.8, -1, -1.9);
  const aim = new THREE.Vector3();

  const ENTRY_Y = -3;
  const MAX_LIFT = 0.78;
  const BOOK_COUNT = 32;
  const volumes = buildVolumePool(BOOK_COUNT);
  const boxGeo = createBookGeometry();
  const pageTex = createPageEdgeTexture();
  const pageEdgeMat = new THREE.MeshPhysicalMaterial({
    map: pageTex,
    color: 0xefe7d6,
    roughness: 0.72,
    metalness: 0,
    envMapIntensity: 0.45
  });

  const spines = COVER_PALETTE.map(pal => new THREE.MeshPhysicalMaterial({
    color: pal.spine, roughness: 0.55, clearcoat: 0.3, envMapIntensity: 0.55
  }));
  const books = [];
  const meshes = [];
  for (let i = 0; i < BOOK_COUNT; i++) {
    const pal = COVER_PALETTE[i % COVER_PALETTE.length];
    const volume = volumes[i];
    const coverTex = createBookCoverTexture(volume, pal, i);
    const coverMat = new THREE.MeshPhysicalMaterial({
      map: coverTex,
      roughness: 0.42,
      clearcoat: 0.55,
      envMapIntensity: 0.55
    });
    const materials = [pageEdgeMat, spines[i % spines.length], coverMat];
    const mesh = new THREE.Mesh(boxGeo, materials);
    const baseX = 1.55 + i * -0.5;
    const baseY = -1.12;
    const baseZ = 0.9 + i * -0.2;
    mesh.position.set(baseX, ENTRY_Y, baseZ);
    mesh.rotation.y = 0.32;
    mesh.userData.bookIndex = i;
    scene.add(mesh);
    meshes.push(mesh);
    books.push({
      i,
      mesh,
      volume,
      baseX,
      baseY,
      baseZ,
      y: ENTRY_Y,
      v: 0,
      released: false
    });
  }

  // The text owns its space. Compose the complete animated shelf into the remaining
  // canvas, retaining perspective rather than cropping the row at a fixed FOV.
  let stage;
  function frameStacks() {
    stage = canvas.getBoundingClientRect();
    const { width: w, height: h } = stage;
    if (!w || !h) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    camera.zoom = 1;
    camera.clearViewOffset();
    camera.aspect = w / h;
    // Present the stack more broadside in a wide, shallow stage. Simply zooming
    // out from the phone's steep, close viewpoint makes its covers postage stamps.
    const panorama = THREE.MathUtils.clamp((camera.aspect - 1) / 2, 0, 1);
    camera.position.lerpVectors(nearEye, wideEye, panorama);
    camera.lookAt(aim.lerpVectors(nearAim, wideAim, panorama));
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const bounds = new THREE.Box2();
    const p = new THREE.Vector3();
    // The 32 centres are collinear; the endpoints bound every book in between.
    // These half-extents enclose the rotated 1 × 1.5 × .2 box and the spring tilt.
    for (const book of [books[0], books[books.length - 1]]) {
      for (const y of [ENTRY_Y, book.baseY + MAX_LIFT + .14]) {
        const z = book.baseZ + Math.max(0, y - book.baseY) * .35;
        for (const dx of [-.52, .52]) for (const dy of [-.79, .79]) for (const dz of [-.36, .36]) {
          p.set(book.baseX + dx, y + dy, z + dz).project(camera);
          bounds.expandByPoint(p);
        }
      }
    }
    const span = bounds.getSize(new THREE.Vector2());
    const center = bounds.getCenter(new THREE.Vector2());
    const pad = Math.min(24, Math.min(w, h) * .04);
    camera.zoom = Math.min((2 - 4 * pad / w) / span.x, (2 - 4 * pad / h) / span.y);
    camera.setViewOffset(w, h, center.x * camera.zoom * w / 2, -center.y * camera.zoom * h / 2, w, h);
    // The sweep's influence is measured from each book's resting position,
    // not its animated pose. Those screen points change only with the camera.
    for (const book of books) {
      p.set(book.baseX, book.baseY + 0.1, book.baseZ).project(camera);
      book.sx = (p.x * 0.5 + 0.5) * w;
      book.sy = (-p.y * 0.5 + 0.5) * h;
    }
  }
  frameStacks();
  new ResizeObserver(frameStacks).observe(canvas);

  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2(-9, -9);
  const coarsePointer = window.matchMedia('(pointer: coarse)').matches;
  let ptrX = -9999;
  let ptrY = -9999;
  let lastMoveTime = performance.now();
  let pointerMoved = false;
  let hoverPending = false;
  const hits = [];
  function hitBook(x, y) {
    pointerNdc.set(x / stage.width * 2 - 1, 1 - y / stage.height * 2);
    raycaster.setFromCamera(pointerNdc, camera);
    hits.length = 0;
    raycaster.intersectObjects(meshes, false, hits);
    return hits[0]?.object.userData.bookIndex;
  }
  let downX = 0;
  let downY = 0;

  canvas.addEventListener('pointermove', event => {
    ptrX = event.clientX - stage.left;
    ptrY = event.clientY - stage.top;
    lastMoveTime = performance.now();
    pointerMoved = true;
    hoverPending = !readerOpen;
  }, { passive: true });

  canvas.addEventListener('pointerdown', event => {
    downX = event.clientX;
    downY = event.clientY;
  });

  canvas.addEventListener('pointerup', event => {
    if (readerOpen) return;
    if (Math.hypot(event.clientX - downX, event.clientY - downY) > 8) return;
    const idx = hitBook(event.clientX - stage.left, event.clientY - stage.top);
    if (idx !== undefined) openReader(books[idx].volume);
  });

  const K = 70;
  const C = 12.5;
  const projVec = new THREE.Vector3();
  const startNow = performance.now();
  let lastNow = startNow;

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;
    const t = (now - startNow) / 1000;
    const w = stage.width;
    const h = stage.height;
    const spread = Math.max(w, h) * 0.085;
    const spreadSq = spread * spread;

    // Active pointer or automatic idle/coarse sweep between book 29 and book 1
    let activeX = ptrX;
    let activeY = ptrY;
    const idleSec = (now - lastMoveTime) / 1000;
    if (!readerOpen && (coarsePointer || !pointerMoved || idleSec > 4)) {
      const u = (Math.sin(t * 0.45) + 1) / 2;
      const sweepIdx = 1 + u * (29 - 1);
      const sx = 1.55 + sweepIdx * -0.5;
      const sz = 0.9 + sweepIdx * -0.2;
      projVec.set(sx, -1.12 + 0.1, sz).project(camera);
      activeX = (projVec.x * 0.5 + 0.5) * w;
      activeY = (-projVec.y * 0.5 + 0.5) * h;
    }

    const subDt = dt / 4;
    for (let i = 0; i < BOOK_COUNT; i++) {
      const b = books[i];
      if (!b.released && t > 0.25 + (32 - i) * 0.035) {
        b.released = true;
      }

      let lift = 0;
      if (b.released && !readerOpen) {
        const dx = b.sx - activeX;
        const dy = (b.sy - activeY) * 0.55;
        const influence = Math.exp(-(dx * dx + dy * dy) / spreadSq);
        lift = MAX_LIFT * influence;
      }

      const targetY = b.released ? b.baseY + lift : ENTRY_Y;
      for (let step = 0; step < 4; step++) {
        const acc = K * (targetY - b.y) - C * b.v;
        b.v += acc * subDt;
        b.y += b.v * subDt;
      }

      b.mesh.position.y = b.y;
      b.mesh.position.z = b.baseZ + Math.max(0, b.y - b.baseY) * 0.35;
      b.mesh.rotation.x = -b.v * 0.012;
    }

    renderer.render(scene, camera);
    // A pen or mouse can deliver many moves per rendered frame. Only its
    // newest hover can be displayed. Clicks still use their own precise point.
    if (hoverPending) {
      hoverPending = false;
      const cursor = !readerOpen && hitBook(ptrX, ptrY) !== undefined ? 'pointer' : '';
      if (canvas.style.cursor !== cursor) canvas.style.cursor = cursor;
    }
  }

  requestAnimationFrame(frame);
}

init404Scene();
