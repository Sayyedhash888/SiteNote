const test = require('node:test');
const assert = require('node:assert/strict');

test('unchanged freehand drawings reuse vector paths without caching compositing or stale viewport coordinates', async t => {
  // Keep the path commands observable without depending on an external rasterizer.
  class Path {
    commands = [];
    moveTo(...p) { this.commands.push(['M', ...p]); }
    lineTo(...p) { this.commands.push(['L', ...p]); }
    quadraticCurveTo(...p) { this.commands.push(['Q', ...p]); }
    closePath() { this.commands.push(['Z']); }
  }
  const nativePath = Object.getOwnPropertyDescriptor(globalThis, 'Path2D');
  Object.defineProperty(globalThis, 'Path2D', { configurable: true, value: Path });
  t.after(() => nativePath ? Object.defineProperty(globalThis, 'Path2D', nativePath) : delete globalThis.Path2D);
  const { paintShape } = await import('../public/canvas-render.mjs');
  const { defaultStyle } = await import('../public/canvas-engine.mjs');
  let records = [];
  const ctx = { save() {}, restore() {}, fill(path) { records.push([path, 'fill', this.globalAlpha]); },
    stroke(path) { records.push([path, 'stroke', this.globalAlpha]); } };
  const paint = (shape, view, dim = 1) => {
    records = [];
    paintShape(ctx, shape, view, new Map([[shape.id, shape]]), undefined, dim);
    return records.at(-1);
  };
  const viewport = { width: 480, height: 260, scrollX: 6, scrollY: 13 };
  for (const type of ['draw', 'highlight']) {
    const shape = { id: 'ink', type, x: 5, y: 7, w: 12, h: 8, rotation: .2,
      anchor: { scrollX: 1, scrollY: 1 }, props: { style: { ...defaultStyle, dash: 'draw', halo: true },
        points: [[0, .1, .25], [.25, 1, .7], [1, .5, .8]] } };
    const [original, op, alpha] = paint(shape, viewport);
    assert.ok(original.commands.length > 1);
    const [same, laterOp, laterAlpha] = paint(shape, { ...viewport }, .5);
    assert.strictEqual(same, original);
    assert.equal(laterOp, op);
    assert.equal(laterAlpha, alpha * .5);
    const compare = (previous, edit, view) => {
      const [updated] = paint(edit, view);
      assert.notStrictEqual(updated, previous);
      assert.notDeepEqual(updated.commands, previous.commands);
      assert.deepEqual(updated.commands, paint(structuredClone(edit), view)[0].commands);
      return updated;
    };
    const scrolled = { ...viewport, scrollY: 67 };
    const afterScroll = compare(original, shape, scrolled);
    const resized = { ...scrolled, width: 361, height: 450 };
    const afterResize = compare(afterScroll, shape, resized);
    compare(afterResize, { ...shape, rotation: -.6 }, resized);
    compare(afterResize, { ...shape, props: { ...shape.props, points: [[0, 0, .4], [1, 1, .8]] } }, resized);
  }
});
