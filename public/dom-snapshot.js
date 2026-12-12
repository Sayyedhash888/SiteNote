import { encodeSnapshot, webpDataUrl } from './snapshot-encoding';
import { createContext, destroyContext, domToCanvas } from 'modern-screenshot';
import { cssFrame, extractPatch } from './visual-patch.mjs';

const blankImage = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%221%22 height=%221%22/%3E';

export async function viewportSnapshot(excluded, { preserveScroll = false, transferPixels = false, kind = 'legacy', point } = {}) {
  const root = document.documentElement;
  const { innerWidth: width, innerHeight: height, scrollX, scrollY } = window;
  if (!width || !height || Math.max(width, height) > 10000 || root.querySelectorAll('*').length > 50000) {
    throw Error('Preview is too large to capture');
  }
  // The renderer makes lazy images eager. Keep offscreen layout boxes, but don't fetch
  // their image sources just to crop them out of the result.
  const visibleSources = new Set();
  for (const image of document.images) {
    const { left, right, top, bottom } = image.getBoundingClientRect();
    if (right > 0 && left < width && bottom > 0 && top < height) {
      visibleSources.add(image.currentSrc || image.src);
    }
  }
  async function renderCanvas(fallback = false) {
    const context = await createContext(root, {
      width, height, scale: Math.min(window.devicePixelRatio || 1, 4096 / Math.max(width, height)),
      timeout: 2200,
      // The renderer's web-font loader injects a style element that strict page CSP can block.
      font: false,
      ...(fallback ? { fetchFn: () => Promise.resolve(blankImage) } :
        { fetch: { requestInit: { credentials: 'omit' }, placeholderImage: blankImage } }),
      filter: node => node !== excluded && !node.matches?.('script, iframe, object, embed, input, textarea, select, [contenteditable], [data-sitenote-private]'),
      onCloneEachNode(clone) {
        // The renderer turns canvas pixels, including the PDF and image viewers, into inline images.
        if (clone.localName === 'img' && !clone.src.startsWith('data:') && (fallback || !visibleSources.has(clone.src))) {
          clone.removeAttribute('srcset');
          clone.src = blankImage;
        }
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
    if (window.origin === 'null') context.sandbox = { remove() {} };
    try { return await domToCanvas(context); }
    finally { destroyContext(context); }
  }
  let canvas;
  try { canvas = await renderCanvas(); }
  catch { canvas = await renderCanvas(true); }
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
