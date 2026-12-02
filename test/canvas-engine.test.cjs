const { test } = require('node:test');
const assert = require('node:assert/strict');

test('sketch paths retain their seed and formatting after reload', async () => {
  const { sketch, outline, normalizeStyle } = await import('../public/canvas-engine.mjs');
  const points = outline('star', 80, 60);
  assert.deepEqual(sketch(points, 'pin', 123), sketch(structuredClone(points), 'pin', 123));
  assert.notDeepEqual(sketch(points, 'pin', 123), sketch(points, 'pin', 124));
  assert.equal(normalizeStyle({ fill: 'pattern', dash: 'dotted' }).fill, 'pattern');
});

test('freehand simplification retains pressure peaks and chronological points', async () => {
  const { simplify } = await import('../public/canvas-engine.mjs');
  assert.deepEqual(simplify([[0, 0, .2], [1, 0, .2], [2, 0, 1], [3, 0, .2], [4, 0, .2]]),
    [[0, 0, .2], [2, 0, 1], [4, 0, .2]]);
});

test('hollow geometry selects the outline, while a fill selects the interior', async () => {
  const { hitShape, defaultStyle } = await import('../public/canvas-engine.mjs');
  const shape = { id: 'id', type: 'geo', geo_kind: 'ellipse', x: 5, y: 5, w: 50, h: 50, rotation: 0, props: { style: defaultStyle } };
  const view = { width: 100, height: 100 };
  assert.equal(hitShape([30, 30], shape, view), false);
  assert.equal(hitShape([30, 5], shape, view), true);
  assert.equal(hitShape([30, 30], { ...shape, props: { style: { ...defaultStyle, fill: 'semi' } } }, view), true);
});

test('arrow endpoints stay put when a bound target is deleted, and layer ranks interpolate', async () => {
  const { arrowPoints, detachBindings, box, fractionalIndex } = await import('../public/canvas-engine.mjs');
  const view = { width: 100, height: 100 };
  const target = { x: 31, y: 20, w: 30, h: 25, rotation: .37 };
  const arrow = { type: 'arrow', x: 5, y: 8, w: 40, h: 30, rotation: .2,
    props: { startBinding: { id: 'target', x: .5, y: .5 } } };
  const shapes = new Map([['target', target]]);
  const detached = detachBindings(arrow, new Set(['target']), shapes);
  assert.equal(detached.props.startBinding, undefined);
  const [bound] = arrowPoints(arrow, box(arrow, view), shapes, view);
  const [fixed] = arrowPoints(detached, box(detached, view), new Map(), view);
  assert.ok(Math.hypot(bound[0] - fixed[0], bound[1] - fixed[1]) < 1e-8);
  assert.equal(fractionalIndex(1, 2), 1.5);
  assert.equal(fractionalIndex(undefined, 2), 1);
  assert.equal(fractionalIndex(2, undefined), 3);
});
