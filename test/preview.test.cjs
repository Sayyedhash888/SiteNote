const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const { runInNewContext } = require('node:vm');
const { readFileSync } = require('node:fs');

test('direct Live URLs cannot target the notebook host; a local bridge is a separate source', () => {
  const { creationInput } = require('../review-input');
  const host = 'notebook.example.org';
  const direct = raw_source => creationInput({ name: 'Review', preview_source: 'live_url', raw_source }, host);
  for (const path of ['/', '/r/disposable', '/owner/disposable', '/preview/disposable/']) {
    assert.throws(() => direct('https://' + host + path), /public HTTPS preview URL/);
  }
  assert.equal(direct('https://preview.example.org/').source, 'url');
  assert.equal(creationInput({ name: 'Review', preview_source: 'localhost', raw_source: '3000' }, host).source, 'local');
});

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
      location: { origin }, window: { innerWidth: 800, innerHeight: 400, devicePixelRatio: 2, addEventListener() {} },
      document: { body: { classList: { add() {}, remove() {} } } },
      crypto: { randomUUID: () => 'current-tab' }, clearTimeout,
      RestrictionTarget: { fromElement() { assert.fail('ineligible display reached cropping'); } },
      ImageCapture: class { constructor() { assert.fail('ineligible display reached frame capture'); } },
      navigator: { mediaDevices: {
        setCaptureHandleConfig: config => configs.push(config),
        getDisplayMedia: async options => {
          assert.equal(options.audio, false);
          assert.equal(options.monitorTypeSurfaces, 'exclude');
          assert.equal(options.surfaceSwitching, 'exclude');
          assert.equal(options.video.width.ideal, 1600);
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

test('preview capture crops before reading pixels, reuses permission, and clears ended tracks', async () => {
  for (const mode of ['element', 'region', 'full']) {
    const cropped = mode !== 'full';
    const surface = { getBoundingClientRect: () => ({ left: 10, top: 20, right: 410, bottom: 220 }) };
    const frame = { parentElement: surface };
    const actions = [];
    let track, config, prompts = 0;
    const capture = runInNewContext(readFileSync('public/capture.js', 'utf8') + '\nscreenshots;', {
      window: { innerWidth: 800, innerHeight: 400, devicePixelRatio: 2, addEventListener() {} },
      location: { origin: 'https://notebook.example.com' }, crypto: { randomUUID: () => String(prompts) },
      setTimeout, clearTimeout, requestAnimationFrame: callback => callback(),
      RestrictionTarget: mode === 'element' ? { fromElement: element => { assert.equal(element, surface); return 'restricted'; } } : undefined,
      CropTarget: cropped ? { fromElement: element => { assert.equal(element, surface); return 'surface'; } } : undefined,
      ImageCapture: class {
        grabFrame() {
          actions.push('frame');
          return { width: cropped ? 800 : 1600, height: cropped ? 400 : 800, close() {} };
        }
      },
      createImageBitmap(_, x, y, width, height) {
        actions.push([x, y, width, height]);
        return { width, height, close() {} };
      },
      document: { body: { classList: { add() {}, remove() {} } },
        createElement: tag => tag === 'video' ? { readyState: 2, videoWidth: 800, videoHeight: 400,
          play() {}, pause() {}, requestVideoFrameCallback(done) { queueMicrotask(done); } } : ({ getContext: () => ({
          drawImage() {}, getImageData: () => ({ data: [255, 255, 255, 255, 10, 10, 10, 255] })
        }) }) },
      navigator: { mediaDevices: {
        setCaptureHandleConfig: value => { config = value; },
        getDisplayMedia: () => {
          prompts++;
          const handle = config.handle;
          track = { getSettings: () => ({ displaySurface: 'browser' }), getCaptureHandle: () => ({ handle }),
            restrictTo: target => actions.push(target),
            cropTo: target => actions.push(target), addEventListener: (_, ended) => { track.ended = ended; },
            stop() {} };
          return { getTracks: () => [track], getVideoTracks: () => [track] };
        }
      } }
    });
    const viewport = { width: 400, height: 200 };
    assert.equal(await capture.grabPreview(frame, viewport, { check: true }), null);
    assert.equal(prompts, 0);
    for (let i = 0; i < 2; i++) (await capture.grabPreview(frame, viewport)).close();
    assert.equal(prompts, 1);
    assert.deepEqual(actions, cropped ? [mode === 'element' ? 'restricted' : 'surface', 'frame', 'frame'] :
      ['frame', [20, 40, 800, 400], 'frame', [20, 40, 800, 400]]);
    const checked = await capture.grabPreview(frame, viewport, { check: true });
    assert.equal(!!checked, cropped);
    checked?.close();
    assert.equal(prompts, 1);
    track.ended();
    assert.equal(await capture.grabPreview(frame, viewport, { check: true }), null);
    (await capture.grabPreview(frame, viewport)).close();
    assert.equal(prompts, 2);
    capture.stopCapture();
  }
});

test('client mode flushes on browse switch for both relayed and direct previews', () => {
  const elements = new Map();
  const element = () => ({
    hidden: false, disabled: false, textContent: '', value: '',
    classList: { toggle() {} },
    setAttribute() {}, removeAttribute() {}, parentElement: { after() {} },
    querySelector: () => ({ setAttribute() {} }),
    addEventListener() {},
    getContext: () => null,
    contentWindow: { postMessage() {} },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 })
  });
  let browseCalls = 0;
  const context = {
    document: { createElement: element, getElementById: id => elements.get(id) ?? elements.set(id, element()).get(id) },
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
