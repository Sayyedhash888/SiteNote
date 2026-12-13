// Some browsers silently return PNG for WebP. Load the fallback only when needed.
function softwareEncode(worker, pixels, quality) {
  return new Promise((resolve, reject) => {
    const fail = () => { clearTimeout(timer); reject(Error('WebP encoding failed.')); };
    const timer = setTimeout(fail, 12000);
    worker.onerror = fail;
    worker.onmessage = ({ data }) => {
      clearTimeout(timer);
      if (data?.type === 'image/webp') resolve(data);
      else fail();
    };
    worker.postMessage({ pixels, quality }, [pixels.data.buffer]);
  });
}

export async function encodeSnapshot(image, source, kind = 'legacy', transferPixels = false) {
  const { x, y, width, height } = source;
  if (width < 1 || height < 1) throw Error('The crop must contain part of the image.');
  const canvas = document.createElement('canvas');
  const live = kind === 'live' || kind === 'live-legacy';
  const legacy = kind === 'legacy' || kind === 'live-legacy';
  const max = live ? 4096 : legacy ? 1280 : 1440;
  const target = (legacy ? 120 : kind === 'live' ? 512 : kind === 'crop' ? 35 : 250) * 1024;
  const qualities = live ? [.94, .88, .8, .73, .65, .65, .6, .55, .5, .45, .4, .35] :
    legacy ? [.75, .66, .57, .48, .4, .32, .24, .18] :
    [kind === 'crop' ? .82 : .78, .65, .52, .52, .48, .4, .32, .24];
  let scale = Math.min(1, max / Math.max(width, height));
  let worker;
  try {
    for (const [step, quality] of qualities.entries()) {
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d', { alpha: false });
      context.fillStyle = 'white';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height);
      let blob = !worker && await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality));
      if (blob?.type !== 'image/webp') {
        // The opaque frame can't launch a same-origin worker. Transfer a bounded
        // viewport to its parent for encoding. Only WebP goes to the review room.
        if (Math.max(canvas.width, canvas.height) > 1920) {
          scale *= 1920 / Math.max(canvas.width, canvas.height);
          continue;
        }
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        if (transferPixels) return { pixels };
        worker ??= new Worker('/__sitenote_notebook/webp-encoder.js', { type: 'module' });
        blob = await softwareEncode(worker, pixels, quality);
      }
      if (blob.size <= target) return { blob, width: canvas.width, height: canvas.height };
      if (live) { if (step >= 4) scale *= .8; }
      else if (legacy) scale *= step < 4 ? .9 : .78;
      else if (step >= 2) scale = Math.min(scale * .8, (step === 2 ? 1200 : 960) / Math.max(width, height));
    }
  } finally { worker?.terminate(); }
  throw Error('The snapshot is too large. Crop a smaller area and try again.');
}

export function webpDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function encodeCloudSnapshot(image, payload, viewport, kind = 'live') {
  const raw = typeof payload === 'string' ? payload.replace(/^data:image\/(png|jpeg|webp);base64,/, '') : '';
  const mime = raw.startsWith('iVBORw0K') ? 'png' : raw.startsWith('/9j') ? 'jpeg' :
    raw.startsWith('UklG') ? 'webp' : null;
  if (!mime) throw Error('Cloud Render did not return a supported image.');
  image.src = 'data:image/' + mime + ';base64,' + raw;
  await image.decode();
  const { width, height } = viewport;
  if (image.naturalWidth !== width || image.naturalHeight < height) {
    throw Error('Rendered viewport does not match this preview.');
  }
  const encoded = await encodeSnapshot(image, { x: 0, y: 0, width, height }, kind);
  return { ...encoded, url: await webpDataUrl(encoded.blob) };
}
