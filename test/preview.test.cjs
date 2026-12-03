const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const { runInNewContext } = require('node:vm');
const { readFileSync } = require('node:fs');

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

test('still capture rejects other tabs and entire displays before reading any pixels', async () => {
  const origin = 'https://notebook.example.com';
  for (const [displaySurface, handle] of [['monitor', 'current-tab'], ['browser', 'other-tab']]) {
    const configs = [];
    let stopped = false;
    const track = {
      getSettings: () => ({ displaySurface }), getCaptureHandle: () => ({ handle }),
      stop() { stopped = true; }
    };
    const context = {
      location: { origin }, crypto: { randomUUID: () => 'current-tab' }, clearTimeout,
      RestrictionTarget: { fromElement() { assert.fail('ineligible display reached cropping'); } },
      ImageCapture: class { constructor() { assert.fail('ineligible display reached frame capture'); } },
      navigator: { mediaDevices: {
        setCaptureHandleConfig: config => configs.push(config),
        getDisplayMedia: async options => {
          assert.equal(options.audio, false);
          assert.equal(options.monitorTypeSurfaces, 'exclude');
          assert.equal(options.surfaceSwitching, 'exclude');
          return { getVideoTracks: () => [track], getTracks: () => [track] };
        }
      } }
    };
    const capture = runInNewContext(readFileSync('public/capture.js', 'utf8') + '\nscreenshots;', context);
    await assert.rejects(capture.capturePreview({}, { width: 800, height: 400 }), /Choose This Tab/);
    assert.equal(stopped, true);
    assert.deepEqual([...configs[0].permittedOrigins], [origin]);
    assert.equal(configs.at(-1).permittedOrigins.length, 0);
  }
});

test('client mode flushes on browse switch for both relayed and direct previews', () => {
  const elements = new Map();
  const element = () => ({
    hidden: false, disabled: false, textContent: '', value: '',
    classList: { toggle() {} },
    setAttribute() {}, removeAttribute() {},
    querySelector: () => ({ setAttribute() {} }),
    addEventListener() {},
    getContext: () => null,
    contentWindow: { postMessage() {} },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 })
  });
  let browseCalls = 0;
  const context = {
    document: { getElementById: id => elements.get(id) ?? elements.set(id, element()).get(id) },
    window: { addEventListener() {} },
    ResizeObserver: class { observe() {} },
    createTextAnnotations: () => ({
      update() {}, finish() {}, inputActive: () => false, focus() {},
      read: () => [], draft: () => [], visibleIds: () => [],
      resetAnchors() {}, hideAnchors() {}, restoreAnchors() {}, freeze() {}, clear() {}, restore() {}
    }),
    URL, setTimeout, clearTimeout
  };
  runInNewContext(readFileSync('public/preview.js', 'utf8') + '\nglobalThis.createPreview = createPreview;', context);
  const preview = context.createPreview({
    changed() {}, moved() {}, resized() {}, notify() {}, health() {},
    editingText() {}, liveChanged() {}, clientMark() {},
    clientBrowse() { browseCalls++; }
  });
  preview.enableClient();
  for (const relayed of [true, false]) {
    browseCalls = 0;
    preview.setSource(relayed ? '/preview/room/' : 'https://example.com/', relayed);
    preview.setMode('marker');
    preview.setMode('text');
    assert.equal(browseCalls, 0);
    preview.setMode('browse');
    assert.equal(browseCalls, 1);
    preview.setMode('text');
    preview.setMode('browse');
    assert.equal(browseCalls, 2);
  }
});
