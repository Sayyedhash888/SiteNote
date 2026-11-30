function viewerPage(kind, size) {
  const pdf = kind === 'pdf';
  const title = pdf ? 'PDF preview' : 'Image preview';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#e9e9e9;color:#151515;font:1rem system-ui,sans-serif}
header{position:sticky;z-index:1;top:0;display:flex;justify-content:space-between;align-items:center;min-height:52px;padding:4px 16px;background:#fff;border-bottom:1px solid #bdbdbd}
button{min-height:44px;padding:0 12px;border:1px solid #707070;border-radius:6px;background:#fff;color:#151515;font:inherit;cursor:pointer}
button:focus-visible{outline:2px solid #151515;outline-offset:3px}main{padding:16px}
canvas{display:block;width:100%;height:auto;background:#fff}
figure{max-width:900px;margin:0 auto 18px}figcaption{margin-top:6px;font-size:.85rem}
.image-view{display:grid;justify-items:center;align-content:center;min-height:calc(100dvh - 52px)}
.image-view canvas{width:auto;max-width:100%;max-height:calc(100dvh - 84px);object-fit:contain}
.image-view[data-actual]{display:block;width:max-content;min-width:100%}.image-view[data-actual] canvas{max-width:none;max-height:none;margin-inline:auto}
#status{padding-inline:16px}
</style></head><body data-kind="${kind}" data-size="${size}">
<header><strong>${title}</strong>${pdf ? '' : '<button type="button" id="zoom" aria-pressed="false" disabled>100% zoom</button>'}</header>
<p id="status" role="status">Opening ${pdf ? 'PDF' : 'image'}…</p>
<main id="pages" class="${pdf ? '' : 'image-view'}" aria-label="${title}"></main>
<script type="module" src="/__sitenote_viewer.js"></script></body></html>`;
}

const viewerScript = String.raw`
const pages = document.getElementById('pages');
const status = document.getElementById('status');
const file = new URL('./__file', import.meta.url);
const size = Number(document.body.dataset.size);
const chunkSize = 1024 * 1024;

async function readRange(begin, end, signal) {
  const response = await fetch(file, { headers: { Range: 'bytes=' + begin + '-' + (end - 1) }, signal });
  if (response.status !== 206) throw Error('File bytes are unavailable.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== end - begin) throw Error('File size changed. Reload the preview.');
  return bytes;
}

function canvasFor(label, width, height, scale, maxPixels = 4000000) {
  const canvas = document.createElement('canvas');
  const bounded = Math.min(scale, 8192 / Math.max(width, height), Math.sqrt(maxPixels / width / height));
  canvas.width = Math.max(1, Math.round(width * bounded));
  canvas.height = Math.max(1, Math.round(height * bounded));
  canvas.style.aspectRatio = width + ' / ' + height;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', label);
  canvas.dataset.sitenoteAnchor = label;
  return canvas;
}

async function showImage() {
  const image = new Image();
  image.crossOrigin = 'anonymous';
  let url;
  if (size > 16 * chunkSize) {
    const chunks = [];
    for (let start = 0; start < size; start += 8 * chunkSize) {
      chunks.push(await readRange(start, Math.min(size, start + 8 * chunkSize)));
    }
    const type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml' };
    url = URL.createObjectURL(new Blob(chunks, { type: type[document.body.dataset.kind] }));
  }
  image.src = url || file.href;
  try { await image.decode(); }
  finally { if (url) URL.revokeObjectURL(url); }
  const canvas = canvasFor('Selected image', image.naturalWidth, image.naturalHeight, 1, 16000000);
  canvas.style.width = image.naturalWidth + 'px';
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  pages.append(canvas);
  const zoom = document.getElementById('zoom');
  zoom.disabled = false;
  zoom.onclick = () => {
    const actual = pages.toggleAttribute('data-actual');
    zoom.setAttribute('aria-pressed', String(actual));
    zoom.textContent = actual ? 'Fit to screen' : '100% zoom';
  };
}

async function showPdf() {
  const { getDocument, GlobalWorkerOptions, PDFDataRangeTransport } = await import('./__sitenote_pdf/build/pdf.min.mjs');
  const assets = new URL('./__sitenote_pdf/', import.meta.url);
  GlobalWorkerOptions.workerSrc = new URL('build/pdf.worker.min.mjs', assets).href;
  const controller = new AbortController();
  let task;
  const first = await readRange(0, Math.min(size, chunkSize), controller.signal);
  class LocalPdf extends PDFDataRangeTransport {
    async requestDataRange(begin, end) {
      try {
        const bytes = new Uint8Array(end - begin);
        for (let start = begin; start < end; start += chunkSize) {
          bytes.set(await readRange(start, Math.min(end, start + chunkSize), controller.signal), start - begin);
        }
        this.onDataRange(begin, bytes);
      } catch {
        if (controller.signal.aborted) return;
        status.hidden = false;
        status.textContent = 'Could not read PDF bytes. Reload the preview.';
        void task.destroy().catch(() => {});
      }
    }
    abort() { controller.abort(); }
  }
  task = getDocument({ range: new LocalPdf(size, first, true), rangeChunkSize: chunkSize, disableAutoFetch: true, disableStream: true,
    cMapUrl: new URL('cmaps/', assets).href, cMapPacked: true, standardFontDataUrl: new URL('standard_fonts/', assets).href,
    iccUrl: new URL('iccs/', assets).href, wasmUrl: new URL('wasm/', assets).href, useWorkerFetch: false });
  const pdf = await task.promise;
  try {
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const dimensions = page.getViewport({ scale: 1 });
      const label = 'Page ' + number + ' of ' + pdf.numPages;
      const canvas = canvasFor(label, dimensions.width, dimensions.height, 1800 / dimensions.width);
      const figure = document.createElement('figure');
      const caption = document.createElement('figcaption');
      caption.textContent = label;
      figure.append(canvas, caption);
      pages.append(figure);
      await page.render({ canvas, viewport: page.getViewport({ scale: canvas.width / dimensions.width }) }).promise;
      page.cleanup();
    }
  } finally { await task.destroy(); }
}

try {
  if (document.body.dataset.kind === 'pdf') await showPdf();
  else await showImage();
  status.hidden = true;
} catch {
  status.textContent = 'Could not open this file. Check the file and reload the preview.';
}
`;

module.exports = { viewerPage, viewerScript };
