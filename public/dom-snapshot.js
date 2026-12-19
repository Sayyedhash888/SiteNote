import { encodeSnapshot, webpDataUrl } from './snapshot-encoding';
import { createContext, destroyContext, domToCanvas } from 'modern-screenshot';
import { cssFrame, extractPatch } from './visual-patch.mjs';

const blankImage = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%221%22 height=%221%22/%3E';

// Only the isolated document can inspect its canvases. The renderer can
// silently substitute a blank clone when both canvas readback methods fail.
function verifyCanvases() {
  const probe = document.createElement('canvas');
  probe.width = probe.height = 1;
  const context = probe.getContext('2d');
  for (const canvas of document.querySelectorAll('canvas')) {
    const box = canvas.getBoundingClientRect();
    if (!canvas.width || !canvas.height || !box.width || !box.height || box.bottom <= 0 ||
        box.right <= 0 || box.top >= innerHeight || box.left >= innerWidth ||
        getComputedStyle(canvas).visibility !== 'visible' || canvas.closest('[data-sitenote-private]')) continue;
    try {
      context.drawImage(canvas, 0, 0, 1, 1);
      context.getImageData(0, 0, 1, 1);
    } catch (error) {
      throw Error('Cannot read visible canvas. ' + error.message);
    }
  }
}

export async function viewportSnapshot(excluded, { preserveScroll = false, transferPixels = false, kind = 'legacy', point } = {}) {
  const root = document.documentElement;
  const isolated = window.origin === 'null';
  const { innerWidth: width, innerHeight: height, scrollX, scrollY } = window;
  const elements = root.querySelectorAll('*');
  if (!width || !height || Math.max(width, height) > 10000 || elements.length > 50000) {
    throw Error('Preview is too large to capture');
  }
  // modern-screenshot catches image fetch failures internally, including CSS
  // URLs. Keep our own inventory of the visible assets it must embed.
  const required = new Map();
  const pending = new Set();
  const failures = new Map();
  function requireAsset(url, type) {
    if (!url || url.startsWith('data:')) return;
    required.set(url, type);
    pending.add(url);
  }
  function background(style) {
    for (const match of style.backgroundImage.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)]*?))\s*\)/gi)) {
      const url = match[1] ?? match[2] ?? match[3];
      if (!url.startsWith('#')) requireAsset(new URL(url, document.baseURI).href, 'background image');
    }
  }
  // Retain ancestors of visible content, including fixed children of offscreen
  // containers. Leave the outer box of each skipped branch in the layout so
  // earlier sections still occupy their space after scrolling.
  const visible = new WeakSet([root]);
  if (document.body) visible.add(document.body);
  function clippedByAncestor(node, style) {
    if (style.position === 'fixed') return false;
    for (let parent = node.parentElement; parent && !visible.has(parent); parent = parent.parentElement) {
      const parentStyle = getComputedStyle(parent);
      const box = parent.getBoundingClientRect();
      if (parentStyle.overflowY !== 'visible' && (box.bottom <= 0 || box.top >= height)) return true;
      if (parentStyle.overflowX !== 'visible' && (box.right <= 0 || box.left >= width)) return true;
      if (parentStyle.position === 'fixed') break;
    }
    return false;
  }
  const started = performance.now();
  let lastYield = started;
  async function yieldToPage() {
    await new Promise(resolve => setTimeout(resolve, 0));
    lastYield = performance.now();
    if (lastYield - started > 6000) throw Error('Preview is too complex to capture quickly.');
  }
  for (const node of [root, ...elements]) {
    if (isolated && performance.now() - lastYield > 16) await yieldToPage();
    const box = node.getBoundingClientRect();
    if (!box.width || !box.height || box.right <= 0 || box.left >= width || box.bottom <= 0 || box.top >= height ||
        excluded?.contains(node) || node.closest('[data-sitenote-private], [contenteditable]')) continue;
    const style = getComputedStyle(node);
    if (style.visibility !== 'visible' || style.opacity === '0') continue;
    if (isolated) {
      if (clippedByAncestor(node, style)) continue;
      for (let parent = node; parent && !visible.has(parent); parent = parent.parentElement) visible.add(parent);
    }
    if (node.localName === 'img') {
      const src = node.currentSrc || node.src;
      if (src && (!node.complete || !node.naturalWidth)) throw Error('Visible image has not loaded.');
      requireAsset(src, 'image');
    }
    background(style);
    for (const pseudo of ['::before', '::after']) {
      const extra = getComputedStyle(node, pseudo);
      if (extra.content !== 'none' && extra.display !== 'none') background(extra);
    }
  }

  async function fetchAsset(url) {
    if (!required.has(url)) return undefined; // Use the renderer for nonessential assets.
    try {
      const response = await fetch(url, { credentials: 'omit', mode: 'cors', signal: AbortSignal.timeout(2200) });
      if (!response.ok) throw Error('HTTP ' + response.status);
      const data = await webpDataUrl(await response.blob());
      const image = new Image();
      image.src = data;
      await image.decode();
      pending.delete(url);
      return data;
    } catch (error) {
      failures.set(url, error.message);
      throw error;
    }
  }

  async function renderCanvas() {
    const context = await createContext(root, {
      width, height, scale: Math.min(window.devicePixelRatio || 1, 4096 / Math.max(width, height)),
      timeout: 2200,
      // The renderer's web-font loader injects a style element that strict page CSP can block.
      font: false,
      fetchFn: fetchAsset,
      fetch: { requestInit: { credentials: 'omit' }, placeholderImage: null },
      filter(node) {
        if (node === excluded || node.matches?.('script, iframe, object, embed, input, textarea, select, [contenteditable], [data-sitenote-private]')) return false;
        if (!isolated) return true;
        if (node === document.head) return false;
        if (node.getRootNode() !== document || node.parentElement?.closest('svg, picture')) return true;
        return visible.has(node.parentElement);
      },
      onCloneEachNode(clone) {
        // The renderer turns canvas pixels, including the PDF and image viewers, into inline images.
        if (clone.localName === 'img' && !clone.src.startsWith('data:') && !required.has(clone.src)) {
          clone.removeAttribute('srcset');
          clone.src = blankImage;
        }
        // The staging widget's style iframe can navigate during a yield.
        if (isolated && performance.now() - lastYield > 16) return yieldToPage();
      },
      onCloneNode(clone) {
        for (const source of clone.querySelectorAll('picture source')) source.removeAttribute('srcset');
        clone.style.setProperty('position', 'relative', 'important');
        clone.style.setProperty('left', -scrollX + 'px', 'important');
        clone.style.setProperty('top', -scrollY + 'px', 'important');
        clone.style.setProperty('overflow', 'visible', 'important');
      }
    });
    // An opaque preview cannot read the library's nested style comparison iframe.
    // Render with the full computed styles instead.
    if (isolated) context.sandbox = { remove() {} };
    try { return await domToCanvas(context); }
    finally { destroyContext(context); }
  }
  verifyCanvases();
  let canvas;
  try { canvas = await renderCanvas(); }
  finally {
    // A renderer success can still mean a blank image or a skipped CSS URL.
    if (pending.size) {
      const url = failures.keys().next().value ?? pending.values().next().value;
      const reason = failures.get(url) || 'Renderer did not embed the resource.';
      throw Error('Incomplete snapshot. Visible ' + required.get(url) + ' could not be captured. ' + reason);
    }
  }
  verifyCanvases();
  if (width !== innerWidth || height !== innerHeight ||
      (!preserveScroll && (scrollX !== window.scrollX || scrollY !== window.scrollY))) throw Error('Viewport changed');
  const image = await encodeSnapshot(canvas, { x: 0, y: 0, width: canvas.width, height: canvas.height },
    kind === 'legacy' ? 'live-legacy' : 'live', transferPixels);
  if (image.pixels) return image;
  let visual_patch;
  if (point) {
    try {
      const frame = cssFrame(canvas, width, height);
      visual_patch = extractPatch(frame, point[0] * frame.width / 100, point[1] * frame.height / 100);
    } catch { /* Optional pin matching must not discard a successful capture. */ }
  }
  return { url: await webpDataUrl(image.blob), width: image.width, height: image.height, visual_patch };
}
