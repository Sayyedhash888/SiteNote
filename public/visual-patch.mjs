const edge = 24;
const half = edge / 2;

function sample(frame, x, y) {
  const luma = new Uint8Array(edge * edge);
  for (let row = 0; row < edge; row++) {
    for (let col = 0; col < edge; col++) {
      luma[row * edge + col] = frame.data[(y + row - half) * frame.width + x + col - half];
    }
  }
  return luma;
}

export function grayscale(rgba, width, height) {
  const data = new Uint8Array(width * height);
  for (let i = 0; i < data.length; i++) {
    data[i] = Math.round((rgba[i * 4] * 77 + rgba[i * 4 + 1] * 150 + rgba[i * 4 + 2] * 29) / 256);
  }
  return { data, width, height };
}

export function cssFrame(image, width, height) {
  const scale = Math.min(1, 1440 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return grayscale(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
}

function stats(values) {
  const n = values.length;
  let sum = 0, squares = 0;
  for (const value of values) { sum += value; squares += value * value; }
  return { mean: sum / n, std: Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2)) };
}

export function extractPatch(frame, x, y) {
  x = Math.round(x);
  y = Math.round(y);
  if (x < half || y < half || x > frame.width - half || y > frame.height - half) return;
  const luma = sample(frame, x, y);
  let dhash = 0n;
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const pos = row * 3 * edge + col * 3;
      dhash = (dhash << 1n) | BigInt(luma[pos] > luma[pos + 2]);
    }
  }
  return { patchSize: edge, searchRadiusCssPx: 160, dhash: dhash.toString(16).padStart(16, '0'),
    ...stats(luma), lumaB64: btoa(String.fromCharCode(...luma)) };
}

export function matchPatch(frame, patch, x, y, radius = 160) {
  if (patch?.patchSize !== edge || patch.std < 6 || patch.lumaB64?.length !== 768) return;
  let target;
  try { target = Uint8Array.from(atob(patch.lumaB64), char => char.charCodeAt(0)); } catch { return; }
  if (target.length !== edge * edge) return;
  const { mean, std } = stats(target);
  if (std < 6) return;
  const centered = Float32Array.from(target, value => value - mean);
  const left = Math.max(half, Math.round(x - radius));
  const top = Math.max(half, Math.round(y - radius));
  const right = Math.min(frame.width - half, Math.round(x + radius));
  const bottom = Math.min(frame.height - half, Math.round(y + radius));
  let best;
  function search(x1, y1, x2, y2, stride) {
    for (let row = y1; row <= y2; row += stride) {
      for (let col = x1; col <= x2; col += stride) {
        let sum = 0, squares = 0, product = 0, index = 0;
        for (let dy = -half; dy < half; dy++) {
          const start = (row + dy) * frame.width + col - half;
          for (let dx = 0; dx < edge; dx++) {
            const value = frame.data[start + dx];
            sum += value;
            squares += value * value;
            product += value * centered[index++];
          }
        }
        const contrast = Math.sqrt(Math.max(0, squares / index - (sum / index) ** 2));
        if (contrast < 6) continue;
        const score = Math.max(-1, Math.min(1, product / (index * contrast * std)));
        const distance = (col - x) ** 2 + (row - y) ** 2;
        if (!best || score > best.score + 1e-7 || (Math.abs(score - best.score) < 1e-7 && distance < best.distance)) {
          best = { x: col, y: row, score, distance };
        }
      }
    }
  }
  search(left, top, right, bottom, 4);
  if (!best) return;
  search(Math.max(left, best.x - 4), Math.max(top, best.y - 4), Math.min(right, best.x + 4), Math.min(bottom, best.y + 4), 1);
  if (best.score >= .78) return { x: best.x, y: best.y, confidence: best.score, match_state: 'visual_matched' };
}

export function viewportMismatch(saved, current) {
  return !!saved?.width && Math.abs(saved.width - current.width) / saved.width > .35;
}
