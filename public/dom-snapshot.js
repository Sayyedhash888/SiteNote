import { encodeSnapshot, webpDataUrl } from './snapshot-encoding';
import { createContext, destroyContext, domToCanvas } from 'modern-screenshot';

export async function viewportSnapshot(excluded, { preserveScroll = false } = {}) {
  const root = document.documentElement;
  const { innerWidth: width, innerHeight: height, scrollX, scrollY } = window;
  if (!width || !height || Math.max(width, height) > 10000 || root.querySelectorAll('*').length > 12000) {
    throw Error('Preview is too large to capture');
  }
  const context = await createContext(root, {
    width, height, scale: Math.min(1, 1280 / Math.max(width, height)),
    timeout: 2200, fetch: { requestInit: { credentials: 'omit' } },
    filter: node => node !== excluded && !node.matches?.('script, iframe, object, embed, input, textarea, select, [contenteditable], [data-sitenote-private]'),
    onCloneNode(clone) {
      clone.style.setProperty('position', 'relative', 'important');
      clone.style.setProperty('left', -scrollX + 'px', 'important');
      clone.style.setProperty('top', -scrollY + 'px', 'important');
      clone.style.setProperty('overflow', 'visible', 'important');
    }
  });
  // An opaque preview cannot read the library's nested style comparison iframe.
  // Render with the full computed styles instead.
  if (window.origin === 'null') context.sandbox = { remove() {} };
  let canvas;
  try { canvas = await domToCanvas(context); }
  finally { destroyContext(context); }
  if (width !== innerWidth || height !== innerHeight ||
      (!preserveScroll && (scrollX !== window.scrollX || scrollY !== window.scrollY))) throw Error('Viewport changed');
  const image = await encodeSnapshot(canvas, { x: 0, y: 0, width: canvas.width, height: canvas.height });
  return { url: await webpDataUrl(image.blob), width: image.width, height: image.height };
}
