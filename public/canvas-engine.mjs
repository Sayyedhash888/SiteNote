export const shapeKinds = ['rect', 'rounded_rect', 'ellipse', 'triangle', 'diamond', 'pill', 'star', 'callout', 'check_box', 'x_box'];
export const colors = ['#E5484D', '#141413', '#FFFFFF', '#2563EB', '#16A34A', '#D97706', '#7C3AED', '#64748B'];
export const caps = ['none', 'arrow', 'triangle', 'dot', 'bar'];
export const defaultStyle = { color: colors[0], opacity: 1, dash: 'draw', fill: 'none', size: 'm',
  font: 'sans', align: 'center', halo: true, startCap: 'none', endCap: 'arrow' };
export const shapeTypes = ['draw', 'highlight', 'geo', 'arrow', 'line', 'text'];
export const widths = { s: 2, m: 3.5, l: 6, xl: 10 };
export const shapeId = /^[a-zA-Z0-9_-]{1,80}$/;
export const validRoute = path => typeof path === 'string' && path.length <= 1024 && /^\/(?![\/\\])[^\s\\]*$/.test(path);
export const routePath = path => {
  if (!validRoute(path)) return '/';
  const [pathname, fragment] = path.split('#', 2);
  return (pathname.split('?')[0].replace(/\/+$/, '') || '/') + (/^!?\//.test(fragment || '') ? '#' + fragment.split('?')[0] : '');
};
export const fractionalIndex = (before, after) => before === undefined ? (after === undefined ? 0 : after - 1) :
  after === undefined ? before + 1 : before + (after - before) / 2;

export function normalizeStyle(value = {}) {
  const choice = (key, values) => values.includes(value[key]) ? value[key] : defaultStyle[key];
  return {
    color: choice('color', colors), opacity: choice('opacity', [.25, .5, .75, 1]), dash: choice('dash', ['draw', 'solid', 'dashed', 'dotted']),
    fill: choice('fill', ['none', 'semi', 'solid', 'pattern']), size: choice('size', Object.keys(widths)),
    font: choice('font', ['sans', 'serif', 'mono', 'draw']), align: choice('align', ['left', 'center', 'right']),
    halo: value.halo !== false, startCap: choice('startCap', caps), endCap: choice('endCap', caps)
  };
}

export const segmentDistance = (p, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
};

export function simplify(points, epsilon = .18) {
  if (points.length < 3) return points;
  const keep = new Set([0, points.length - 1]);
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [left, right] = stack.pop();
    let largest = epsilon, index = left;
    for (let i = left + 1; i < right; i++) {
      const distance = segmentDistance(points[i], points[left], points[right]);
      const pressure = Math.abs((points[i][2] ?? .5) - ((points[left][2] ?? .5) +
        ((points[right][2] ?? .5) - (points[left][2] ?? .5)) * (i - left) / (right - left)));
      const error = Math.max(distance, pressure * epsilon * 2);
      if (error > largest) { largest = error; index = i; }
    }
    if (index !== left) {
      keep.add(index);
      stack.push([left, index], [index, right]);
    }
  }
  return points.filter((_, index) => keep.has(index));
}

export function seeded(id, seed) {
  let state = seed | 0;
  for (const char of id) state = Math.imul(state ^ char.charCodeAt(0), 16777619);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let n = Math.imul(state ^ (state >>> 15), 1 | state);
    n ^= n + Math.imul(n ^ (n >>> 7), 61 | n);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

export function sketch(points, id, seed, pass = 0) {
  const random = seeded(id, seed + pass);
  return points.map(([x, y]) => [x + (random() - .5) * 1.6, y + (random() - .5) * 1.6]);
}

export const quadratic = (a, b, c, t) => a.map((v, axis) => (1 - t) ** 2 * v + 2 * (1 - t) * t * b[axis] + t ** 2 * c[axis]);
export const rotatePoint = ([x, y], [cx, cy], rotation) => [
  cx + Math.cos(rotation) * (x - cx) - Math.sin(rotation) * (y - cy),
  cy + Math.sin(rotation) * (x - cx) + Math.cos(rotation) * (y - cy)
];

const ring = (cx, cy, rx, ry, steps, start = 0) => Array.from({ length: steps }, (_, i) => {
  const a = start + 2 * Math.PI * i / steps;
  return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
});

export function outline(kind, w, h) {
  if (kind === 'ellipse') return ring(w / 2, h / 2, w / 2, h / 2, 48);
  if (kind === 'triangle') return [[w / 2, 0], [w, h], [0, h]];
  if (kind === 'diamond') return [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]];
  if (kind === 'star') return ring(w / 2, h / 2, w / 2, h / 2, 10, -Math.PI / 2)
    .map(([x, y], i) => i % 2 ? [(x + w / 2) / 2, (y + h / 2) / 2] : [x, y]);
  if (kind === 'rounded_rect' || kind === 'pill' || kind === 'callout') {
    const bottom = kind === 'callout' ? h * .77 : h;
    const r = Math.min(w, bottom) * (kind === 'pill' ? .5 : .19);
    const points = [[w - r, r], [w - r, bottom - r], [r, bottom - r], [r, r]].flatMap(([cx, cy], index) =>
      Array.from({ length: 9 }, (_, step) => {
        const angle = (-1 + index + step / 8) * Math.PI / 2;
        return [cx + Math.cos(angle) * r, cy + Math.sin(angle) * r];
      }));
    if (kind === 'callout') points.splice(18, 0, [w * .57, bottom], [w * .23, h], [w * .32, bottom]);
    return points;
  }
  return [[0, 0], [w, 0], [w, h], [0, h]];
}

export function box(shape, view) {
  const { width, height, scrollX = 0, scrollY = 0 } = view;
  const { scrollX: oldX = 0, scrollY: oldY = 0 } = shape.anchor || {};
  return { x: (shape.x + oldX) * width / 100 - scrollX, y: (shape.y + oldY) * height / 100 - scrollY,
    w: shape.w * width / 100, h: shape.h * height / 100 };
}

export function positionBinding(binding, shapes, view, pinPoint) {
  if (!binding) return;
  if (binding.kind === 'pin') return pinPoint?.(binding.id);
  const target = shapes.get(binding.id);
  if (!target || target.deleted_at) return;
  const { x, y, w, h } = box(target, view);
  return rotatePoint([x + binding.x * w, y + binding.y * h], [x + w / 2, y + h / 2], target.rotation);
}

export function arrowPoints(shape, bounds, shapes, view, pinPoint) {
  const { x, y, w, h } = bounds;
  const mid = [x + w / 2, y + h / 2];
  const point = ([u, v]) => rotatePoint([x + w * u, y + h * v], mid, shape.rotation);
  const props = shape.props;
  return [positionBinding(props.startBinding, shapes, view, pinPoint) || point(props.start || [0, 0]),
    point(props.bend || [.5, .5]),
    positionBinding(props.endBinding, shapes, view, pinPoint) || point(props.end || [1, 1])];
}

export function geometry(shape, view, shapes = new Map(), pinPoint) {
  const bounds = box(shape, view);
  const { x, y, w, h } = bounds;
  const center = [x + w / 2, y + h / 2];
  const place = ([u, v]) => rotatePoint([x + u, y + v], center, shape.rotation);
  if (shape.type === 'arrow' || shape.type === 'line') {
    const curve = arrowPoints(shape, bounds, shapes, view, pinPoint);
    return { bounds, curve, center: quadratic(...curve, .5), points: Array.from({ length: 33 }, (_, i) => quadratic(...curve, i / 32)) };
  }
  if (shape.type === 'draw' || shape.type === 'highlight') {
    const points = (shape.props.points || []).map(([u, v, p]) => [...place([w * u, h * v]), p]);
    return { bounds, center, points };
  }
  return { bounds, center, closed: true, points: outline(shape.geo_kind, w, h).map(place) };
}

// Use the same projected geometry as the screenshot, including scroll, rotation
// and bound arrowheads. All persisted coordinates are viewport percentages.
export function markGeometry(shape, view, shapes, pinPoint) {
  const { points, curve } = geometry(shape, view, shapes, pinPoint);
  if (!points.length) return;
  const percent = ([x, y]) => [x * 100 / view.width, y * 100 / view.height]
    .map(n => Math.max(0, Math.min(100, Math.round(n * 10000) / 10000)));
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  if (right < 0 || bottom < 0 || left > view.width || top > view.height) return;
  const from = percent([left, top]), to = percent([right, bottom]);
  const target = shape.type === 'arrow' ? curve[shape.props.style.endCap === 'none' && shape.props.style.startCap !== 'none' ? 0 : 2] :
    shape.type === 'text' ? [left, top] : [(left + right) / 2, (top + bottom) / 2];
  return { id: shape.id, type: shape.type, from, to, point: percent(target),
    ...(curve ? { start: percent(curve[0]), end: percent(curve[2]) } : {}) };
}

function inPolygon(point, vertices) {
  const [x, y] = point;
  let inside = false;
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const [a, b] = vertices[i], [c, d] = vertices[j];
    if ((b > y) !== (d > y) && x < (c - a) * (y - b) / (d - b) + a) inside = !inside;
  }
  return inside;
}

export function hitShape(point, shape, view, shapes, pinPoint) {
  const { points, center, bounds, closed } = geometry(shape, view, shapes, pinPoint);
  const style = shape.props.style;
  if ((shape.type === 'text' || (closed && style.fill !== 'none')) && inPolygon(point, points)) return true;
  if (shape.props.text && ['geo', 'arrow', 'line'].includes(shape.type) &&
      Math.abs(point[0] - center[0]) < Math.min(bounds.w / 2 + 8, shape.props.text.length * 5 + 8) &&
      Math.abs(point[1] - center[1]) < 11) return true;
  const distance = shape.type === 'highlight' ? Math.max(8, widths[style.size] * 2.5) : 8 + widths[style.size] / 2;
  if (points.length === 1) return segmentDistance(point, points[0], points[0]) <= distance;
  return points.some((p, i) => (i || closed) && segmentDistance(point, p, points[(i + points.length - 1) % points.length]) <= distance);
}

export function inkOutline(points, width) {
  if (points.length === 1) return ring(points[0][0], points[0][1], width / 2, width / 2, 16);
  const sides = [[], []];
  for (const [i, point] of points.entries()) {
    const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy) || 1;
    const taper = Math.min(1, .22 + Math.min(i, points.length - 1 - i) * .3);
    const radius = width * (.35 + .5 * (point[2] ?? .5)) * taper;
    sides[0].push([point[0] - dy * radius / length, point[1] + dx * radius / length]);
    sides[1].push([point[0] + dy * radius / length, point[1] - dx * radius / length]);
  }
  return sides[0].concat(sides[1].reverse());
}

export function detachBindings(shape, removed, shapes, pinPoint) {
  if (!['arrow', 'line'].includes(shape.type)) return shape;
  const keys = ['start', 'end'].filter(key => removed.has(shape.props[key + 'Binding']?.id));
  if (!keys.length) return shape;
  const view = { width: 100, height: 100 };
  const bounds = box(shape, view);
  const midpoint = [bounds.x + bounds.w / 2, bounds.y + bounds.h / 2];
  const props = { ...shape.props };
  for (const key of keys) {
    const position = positionBinding(props[key + 'Binding'], shapes, view, pinPoint);
    if (position) {
      const [x, y] = rotatePoint(position, midpoint, -shape.rotation);
      props[key] = [(x - bounds.x) / (bounds.w || 1), (y - bounds.y) / (bounds.h || 1)];
    }
    delete props[key + 'Binding'];
  }
  return { ...shape, props };
}
