const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const { runInNewContext } = require('node:vm');

test('anchor projection scales around the live element point when the viewport halves', () => {
  const { text } = buildSync({ entryPoints: ['public/preview-hook.js'], bundle: true, format: 'cjs', write: false }).outputFiles[0];
  const module = { exports: {} };
  runInNewContext(text, { module });
  const { projectAnchor } = module.exports;
  const witness = { point: [60, 50], offset: [50, 50], size: [200, 100], viewport: { width: 1000, height: 400 } };
  const rect = { left: 150, top: 125, width: 150, height: 50 };
  const { point, scale } = projectAnchor(witness, rect, 500, 400);
  assert.deepEqual([...point], [45, 37.5]);
  assert.deepEqual([...scale], [1.5, 0.5]);
  assert.deepEqual([point[0] + (80 - 60) * scale[0], point[1] + (60 - 50) * scale[1]], [75, 42.5]);
});
