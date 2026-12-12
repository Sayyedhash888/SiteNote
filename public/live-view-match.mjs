const width = 120;
const height = 180;
const minimumFeatures = 28;
let sampleContext;

export function sampleView(image) {
  if (!sampleContext) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    sampleContext = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    sampleContext.imageSmoothingQuality = 'high';
    sampleContext.globalCompositeOperation = 'copy';
  }
  sampleContext.drawImage(image, 0, 0, width, height);
  const { data } = sampleContext.getImageData(0, 0, width, height);
  return Uint8Array.from({ length: width * height }, (_, i) => {
    const offset = i * 4;
    return (data[offset] * 77 + data[offset + 1] * 150 + data[offset + 2] * 29) >> 8;
  });
}

export function viewFeatures(image) {
  const features = [];
  for (let y = 18; y < height - 12; y++) {
    for (let x = 2; x < width - 2; x += 2) {
      const index = y * width + x;
      const horizontal = Math.abs(image[index - 1] - image[index + 1]);
      const vertical = Math.abs(image[index - width] - image[index + width]);
      const edge = horizontal >= vertical ? 1 : width;
      if (Math.max(horizontal, vertical) >= 9) features.push({ index, edge, before: image[index - edge], after: image[index + edge] });
    }
  }
  return features;
}

function nearbyFeatures(features, focus) {
  const [x, y] = focus;
  const local = features.filter(({ index }) => Math.abs(index % width / width * 100 - x) <= 15 &&
    Math.abs(Math.floor(index / width) / height * 100 - y) <= 15);
  return local.length >= minimumFeatures ? local : undefined;
}

// Search vertical displacement only. Ambiguous or untextured views fall back to the saved evidence.
export function matchView(features, current) {
  if (features.length < minimumFeatures) return;
  const candidates = [];
  for (let shift = -height + 20; shift <= height - 20; shift++) {
    let seen = 0, agreed = 0;
    for (const { index, edge, before, after } of features) {
      const at = index + shift * width;
      if (at < 10 * width || at >= current.length - 10 * width) continue;
      seen++;
      const low = current[at - edge], high = current[at + edge];
      if (Math.abs(low - before) <= 28 && Math.abs(high - after) <= 28 &&
          Math.abs((low - high) - (before - after)) <= Math.max(8, Math.abs(before - after) * .55)) agreed++;
    }
    if (seen >= Math.max(minimumFeatures, features.length * .28)) {
      const score = agreed / seen - .18 * (1 - seen / features.length);
      candidates.push({ shift, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (!best || best.score < .62) return;
  if (candidates.some(candidate => Math.abs(candidate.shift - best.shift) > 3 && candidate.score > best.score - .055)) return;
  return best.shift * 100 / height;
}

export function trackLiveMarkup(preview, capture, changed) {
  const references = [];
  let timer, lastCapture = 0, movingUntil = 0;
  const eligible = () => preview.isDirect() && !preview.clientView().scroll &&
    capture.canCheckPreview(preview.frame);
  const activeIn = ({ generation, viewport }) => references.filter(entry => entry.generation === generation &&
    Math.abs(entry.viewport.width - viewport.width) <= viewport.width * .03 &&
    Math.abs(entry.viewport.height - viewport.height) <= viewport.height * .1);
  const visible = () => eligible() && preview.mode() === 'browse' && !preview.capturedView()
    ? activeIn(preview.clientView()).filter(entry => entry.offset !== undefined) : [];

  async function check() {
    timer = undefined;
    if (!eligible()) {
      references.length = 0;
      changed();
      return;
    }
    const view = preview.clientView();
    const active = activeIn(view);
    if (!active.length) {
      references.length = 0;
      changed();
      return;
    }
    if (preview.mode() === 'browse' && !preview.capturedView() && !document.hidden && !document.querySelector('dialog[open]')) {
      let frame;
      let pixels;
      try {
        frame = await capture.grabPreview(preview.frame, view.viewport, { check: true });
        pixels = frame && sampleView(frame);
      } catch { /* The marks stay hidden until another check verifies their position. */ }
      finally {
        frame?.close();
      }
      if (pixels) lastCapture = performance.now();
      if (pixels || performance.now() - lastCapture > 1500) {
        let moved = false;
        for (const entry of active) {
          const offset = pixels ? (entry.local && matchView(entry.local, pixels)) ?? matchView(entry.features, pixels) : undefined;
          if (offset === undefined && pixels && !entry.missed && entry.offset !== undefined) {
            entry.missed = true;
            movingUntil = performance.now() + 500;
            continue;
          }
          if (offset !== undefined) entry.missed = false;
          moved ||= entry.offset !== offset;
          entry.offset = offset;
        }
        if (moved) {
          movingUntil = performance.now() + 500;
          changed();
        }
      }
    }
    if (timer === undefined) timer = setTimeout(check, performance.now() < movingUntil ? 90 : 200);
  }

  return {
    visible,
    linkNote(operationId, noteId) {
      const entry = references.find(reference => reference.operationId === operationId);
      if (entry) entry.noteId = noteId;
    },
    offsets() {
      const offsets = new Map();
      for (const entry of visible()) for (const id of entry.shapes) offsets.set(id, entry.offset);
      return offsets;
    },
    async add(image, body, ops, current, position) {
      if (!eligible() || current.key !== preview.clientView().key || typeof image.close !== 'function') return;
      const shape = ops.find(op => op.shape)?.shape;
      const stroke = body.strokes[0];
      const point = shape ? [shape.x + shape.w / 2, shape.y + shape.h / 2] :
        stroke ? [0, 1].map(axis => (Math.min(...stroke.points.map(point => point[axis])) +
          Math.max(...stroke.points.map(point => point[axis]))) / 2) : position;
      let features = viewFeatures(sampleView(image));
      if (!activeIn(current).length) {
        // The first captured frame can still reflect the browser permission prompt or a preview that is settling.
        const verify = await capture.grabPreview(preview.frame, current.viewport, { check: true });
        if (!verify) return;
        try {
          const pixels = sampleView(verify);
          const offset = matchView(nearbyFeatures(features, point) || features, pixels);
          if (offset === undefined || Math.abs(offset) > 2) return;
          features = viewFeatures(pixels);
        }
        finally { verify.close(); }
        if (!eligible() || current.key !== preview.clientView().key) return;
      }
      if (features.length < minimumFeatures) return;
      const { strokes, textAnnotations } = body;
      references.push({ operationId: body.operationId, generation: current.generation, viewport: current.viewport, strokes, textAnnotations,
        local: nearbyFeatures(features, point), shapes: new Set(ops.filter(op => op.shape).map(op => op.id)),
        features, offset: 0, missed: false });
      lastCapture = performance.now();
      if (references.length > 8) references.shift();
      if (timer === undefined) timer = setTimeout(check, 200);
      return true;
    }
  };
}
