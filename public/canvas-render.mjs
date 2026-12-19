import { geometry, inkOutline, sketch, widths } from './canvas-engine.mjs';

const fontFamily = { sans: 'system-ui', serif: 'Georgia', mono: 'monospace', draw: 'cursive' };
const svg = 'http://www.w3.org/2000/svg';
const tiles = new Map();

export function hatchId(color, size) { return 'sn-hatch-' + color.slice(1) + '-' + size; }

function pattern(ctx, color, size) {
  const id = hatchId(color, size);
  if (!tiles.has(id)) {
    const tile = document.createElement('canvas');
    const step = Math.round(7 + widths[size] * .6);
    tile.width = tile.height = step;
    const brush = tile.getContext('2d');
    brush.strokeStyle = color;
    brush.globalAlpha = .48;
    brush.lineWidth = 1;
    brush.beginPath();
    brush.moveTo(-1, step + 1);
    brush.lineTo(step + 1, -1);
    brush.moveTo(-1, 1);
    brush.lineTo(1, -1);
    brush.moveTo(step - 1, step + 1);
    brush.lineTo(step + 1, step - 1);
    brush.stroke();
    tiles.set(id, tile);
  }
  return ctx.createPattern(tiles.get(id), 'repeat');
}

export function hatchDefinitions(styles) {
  const defs = document.createElementNS(svg, 'defs');
  for (const [id, style] of new Map(styles.map(style => [hatchId(style.color, style.size), style]))) {
    const hatch = document.createElementNS(svg, 'pattern');
    const edge = Math.round(7 + widths[style.size] * .6);
    for (const [name, value] of Object.entries({ id, width: edge, height: edge, patternUnits: 'userSpaceOnUse' })) hatch.setAttribute(name, value);
    const line = document.createElementNS(svg, 'path');
    line.setAttribute('d', `M0 ${edge}L${edge} 0`);
    line.setAttribute('stroke', style.color);
    line.setAttribute('opacity', '.48');
    hatch.append(line);
    defs.append(hatch);
  }
  return defs;
}

function path(points, closed, smooth = false) {
  const line = new Path2D();
  if (!points.length) return line;
  line.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i];
    if (smooth && i < points.length - 1) {
      line.quadraticCurveTo(x, y, (x + points[i + 1][0]) / 2, (y + points[i + 1][1]) / 2);
    } else line.lineTo(x, y);
  }
  if (closed) line.closePath();
  return line;
}

function capPath(kind, end, from, size) {
  if (kind === 'none') return;
  const angle = Math.atan2(end[1] - from[1], end[0] - from[0]);
  const point = (x, y) => [end[0] + x * Math.cos(angle) - y * Math.sin(angle), end[1] + x * Math.sin(angle) + y * Math.cos(angle)];
  if (kind === 'dot') {
    const dot = new Path2D();
    dot.arc(end[0], end[1], size * .35, 0, Math.PI * 2);
    return { shape: dot, filled: true };
  }
  if (kind === 'bar') return { shape: path([point(0, -size * .5), point(0, size * .5)]) };
  return { shape: path([point(-size, -size * .45), end, point(-size, size * .45)], kind === 'triangle'),
    filled: kind === 'triangle' };
}

function label(ctx, shape, info, contrast) {
  const text = shape.props.text;
  if (!text) return;
  const { style } = shape.props;
  const arrow = ['arrow', 'line'].includes(shape.type);
  const { w, h } = info.bounds;
  const size = Math.max(10, Math.min(14 + widths[style.size], shape.type === 'geo' ? h * .42 : 27));
  const area = arrow ? 220 : Math.max(12, w - 14);
  const [cx, cy] = info.center;
  ctx.save();
  ctx.translate(cx, cy);
  if (!arrow) ctx.rotate(shape.rotation);
  ctx.font = size + 'px ' + fontFamily[style.font];
  const shown = textLines(ctx, text, area).slice(0, arrow ? 2 : Math.max(1, Math.floor(h / (size * 1.2))));
  const lineHeight = size * 1.2;
  const offset = (shown.length - 1) * lineHeight / 2;
  const x = arrow || style.align === 'center' ? 0 : style.align === 'left' ? -area / 2 : area / 2;
  ctx.textAlign = arrow ? 'center' : style.align;
  ctx.textBaseline = 'middle';
  if (arrow) {
    const width = Math.min(area, Math.max(...shown.map(line => ctx.measureText(line).width))) + 14;
    const pill = new Path2D();
    pill.roundRect(-width / 2, -offset - lineHeight / 2, width, offset * 2 + lineHeight, 6);
    ctx.fillStyle = contrast;
    ctx.fill(pill);
  }
  ctx.fillStyle = style.fill === 'solid' && !arrow ? contrast : style.color;
  for (const [i, line] of shown.entries()) {
    const y = i * lineHeight - offset;
    if (style.halo && !arrow && style.fill !== 'solid') {
      ctx.strokeStyle = contrast;
      ctx.lineWidth = 3;
      ctx.strokeText(line, x, y, area);
    }
    ctx.fillText(line, x, y, area);
  }
  ctx.restore();
}

function textLines(ctx, text, area) {
  const lines = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/)) {
      if (line && ctx.measureText(line + ' ' + word).width > area) { lines.push(line); line = word; }
      else line += (line ? ' ' : '') + word;
    }
    lines.push(line);
  }
  return lines;
}

// Editor shapes are immutable: each edit produces a new shape and points array.
// Keep just the last viewport's vector path per shape. Never cache bitmap pixels,
// compositing/opacity, text metrics, or geometry that depends on another shape/pin.
const inkPaths = new WeakMap();
function inkPath(shape, view, thickness) {
  const { width, height, scrollX = 0, scrollY = 0 } = view;
  const old = inkPaths.get(shape);
  if (old && old.width === width && old.height === height && old.scrollX === scrollX && old.scrollY === scrollY) return old.line;
  const { points } = geometry(shape, view);
  const line = shape.type === 'highlight' ? path(points, false, true) : path(inkOutline(points, thickness), true, true);
  inkPaths.set(shape, { width, height, scrollX, scrollY, line });
  return line;
}

export function paintShape(ctx, shape, view, shapes, pinPoint, dim = 1) {
  const { style } = shape.props;
  const thickness = widths[style.size];
  const contrast = style.color === '#FFFFFF' || style.color === '#D97706' ? '#141413' : '#FFFFFF';
  ctx.save();
  ctx.globalAlpha = style.opacity * dim;
  ctx.lineJoin = 'round';
  ctx.lineCap = shape.type === 'highlight' ? 'butt' : 'round';
  if (shape.type === 'highlight') {
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha *= .32;
    ctx.strokeStyle = style.color === '#FFFFFF' ? '#64748B' : style.color;
    ctx.lineWidth = thickness * 4 + 7;
    ctx.stroke(inkPath(shape, view, thickness));
    ctx.restore();
    return;
  }
  if (shape.type === 'draw' && style.dash === 'draw') {
    const outline = inkPath(shape, view, thickness);
    if (style.halo) {
      ctx.strokeStyle = contrast;
      ctx.lineWidth = 2;
      ctx.stroke(outline);
    }
    ctx.fillStyle = style.color;
    ctx.fill(outline);
    ctx.restore();
    return;
  }
  const geom = geometry(shape, view, shapes, pinPoint);
  const { points, curve, closed } = geom;
  if (shape.type === 'text') {
    label(ctx, shape, geom, contrast);
    ctx.restore();
    return;
  }
  const contour = path(points, closed, shape.type === 'draw');
  if (closed && style.fill !== 'none') {
    ctx.fillStyle = style.fill === 'pattern' ? pattern(ctx, style.color, style.size) :
      style.fill === 'semi' ? style.color + '24' : style.color;
    ctx.fill(contour);
  }
  const stroke = curve && style.dash !== 'draw' ? new Path2D() : contour;
  if (stroke !== contour) {
    stroke.moveTo(...curve[0]);
    stroke.quadraticCurveTo(...curve[1], ...curve[2]);
  }
  if (style.halo) {
    ctx.strokeStyle = contrast;
    ctx.lineWidth = thickness + 2;
    ctx.stroke(stroke);
  }
  ctx.strokeStyle = style.color;
  ctx.fillStyle = style.color;
  ctx.lineWidth = thickness;
  if (style.dash === 'dashed') ctx.setLineDash([thickness * 3, thickness * 1.75]);
  if (style.dash === 'dotted') ctx.setLineDash([.05, thickness * 2]);
  if (style.dash === 'draw') {
    ctx.stroke(path(sketch(points, shape.id, shape.seed), closed));
    ctx.globalAlpha *= .48;
    ctx.stroke(path(sketch(points, shape.id, shape.seed, 1), closed));
    ctx.globalAlpha = style.opacity * dim;
  } else ctx.stroke(stroke);
  ctx.setLineDash([]);
  if (['check_box', 'x_box'].includes(shape.geo_kind)) {
    const { x, y, w, h } = geom.bounds;
    const mark = shape.geo_kind === 'check_box' ? [[.22, .5], [.43, .72], [.79, .3]] :
      [[.25, .25], [.75, .75]];
    ctx.save();
    ctx.translate(x + w / 2, y + h / 2);
    ctx.rotate(shape.rotation);
    const project = vertex => vertex.map(([a, b]) => [(a - .5) * w, (b - .5) * h]);
    ctx.stroke(path(project(mark)));
    if (shape.geo_kind === 'x_box') ctx.stroke(path(project([[.75, .25], [.25, .75]])));
    ctx.restore();
  }
  if (shape.type === 'arrow') {
    for (const item of [capPath(style.startCap, curve[0], curve[1], thickness * 2.8),
      capPath(style.endCap, curve[2], curve[1], thickness * 2.8)]) {
      if (!item) continue;
      if (item.filled) ctx.fill(item.shape);
      else ctx.stroke(item.shape);
    }
  }
  label(ctx, shape, geom, contrast);
  ctx.restore();
}

export function paintShapes(ctx, shapes, view, pinPoint, dimmed = new Set(), included) {
  const ordered = [...shapes.values()].sort((a, b) => a.z_index - b.z_index || a.id.localeCompare(b.id));
  for (const shape of ordered) {
    if (!included || included.has(shape.id)) paintShape(ctx, shape, view, shapes, pinPoint, dimmed.has(shape.id) ? .3 : 1);
  }
}

export function paintSketch(canvas, shapes, { width, height }, scroll) {
  const ratio = Math.min(1, 1280 / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * ratio));
  canvas.height = Math.max(1, Math.round(height * ratio));
  const context = canvas.getContext('2d');
  context.scale(canvas.width / width, canvas.height / height);
  paintShapes(context, new Map(shapes.map(shape => [shape.id, shape])),
    { width, height, scrollX: scroll?.x || 0, scrollY: scroll?.y || 0 });
}

export async function compositeEvidence(image, view, shapes, pinPositions, legacy, managed = true, included, transparent = false, point) {
  const { encodeSnapshot, webpDataUrl } = await import('./snapshot-encoding.js');
  const { imageBlob } = await import('./local-snapshots.js');
  const liveCapture = typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap;
  let bitmap = image;
  if (image && !liveCapture) {
    const blob = imageBlob(image);
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      // Older mobile engines may decode WebP in an image but not as a bitmap.
      bitmap = new Image();
      bitmap.src = URL.createObjectURL(blob);
      try { await bitmap.decode(); }
      finally { URL.revokeObjectURL(bitmap.src); }
    }
  }
  try {
    const canvas = document.createElement('canvas');
    const ratio = Math.min(1, 1280 / Math.max(view.width, view.height));
    canvas.width = bitmap?.width || Math.max(1, Math.round(view.width * ratio));
    canvas.height = bitmap?.height || Math.max(1, Math.round(view.height * ratio));
    const ctx = canvas.getContext('2d');
    if (bitmap) ctx.drawImage(bitmap, 0, 0);
    else if (!transparent) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
    // The first pointer press can be a box corner or an arrow's tail.
    // Sample the final target before painting the marks over it.
    let patch = image?.visual_patch;
    if (point && managed && bitmap) {
      patch = undefined;
      try {
        const { cssFrame, extractPatch } = await import('./visual-patch.mjs');
        const frame = cssFrame(canvas, view.width, view.height);
        patch = extractPatch(frame, point[0] * frame.width / 100, point[1] * frame.height / 100);
      } catch { /* Optional matching must not block the screenshot. */ }
    }
    ctx.scale(canvas.width / view.width, canvas.height / view.height);
    paintShapes(ctx, new Map(shapes.map(shape => [shape.id, shape])), view, id => pinPositions?.[id], undefined, included);
    for (const stroke of legacy.strokes) {
      const line = path(stroke.points.map(([x, y]) => [x * view.width / 100, y * view.height / 100]));
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(1.5, stroke.size * Math.min(view.width, view.height) / 100);
      ctx.strokeStyle = '#151515';
      ctx.stroke(line);
    }
    for (const label of legacy.textAnnotations) {
      const [x, y] = label.position.map(value => value / 100);
      ctx.font = '650 19.2px system-ui';
      ctx.textBaseline = 'top';
      const area = Math.min(view.width * .74, ctx.measureText('0').width * 26);
      const lines = textLines(ctx, label.text, area);
      const lineHeight = 19.2 * 1.35;
      const width = Math.min(area, Math.max(...lines.map(line => ctx.measureText(line).width)));
      const left = x * (view.width - width);
      const top = y * Math.max(0, view.height - lines.length * lineHeight);
      ctx.strokeStyle = 'white';
      ctx.lineWidth = 3;
      ctx.fillStyle = '#151515';
      for (const [i, line] of lines.entries()) {
        ctx.strokeText(line, left, top + i * lineHeight, area);
        ctx.fillText(line, left, top + i * lineHeight, area);
      }
    }
    if (transparent) return { drawingOnly: true, blob: await new Promise(resolve => canvas.toBlob(resolve)) };
    const result = await encodeSnapshot(canvas, { x: 0, y: 0, width: canvas.width, height: canvas.height },
      image ? (managed ? 'live' : 'live-legacy') : managed ? 'context' : 'legacy');
    return { ...result, url: await webpDataUrl(result.blob), visual_patch: patch };
  } finally { if (!liveCapture) bitmap?.close?.(); }
}
