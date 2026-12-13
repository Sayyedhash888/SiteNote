const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const source = readFileSync('public/capture.js', 'utf8') + '\nscreenshots;';
const turn = () => new Promise(resolve => setImmediate(resolve));

function harness({ callback = true, navigator = {}, softwareCrop = false, blankFirst = false, failedReads = 0 } = {}) {
  const timers = new Map();
  let timerId = 0, handle, resolvePlay, presented;
  const actions = [];
  const frame = { parentElement: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 300, bottom: 200 }) } };
  const viewport = { width: 300, height: 200 };
  const video = {
    readyState: 0, videoWidth: 0, videoHeight: 0,
    play() { actions.push('play'); return new Promise(resolve => { resolvePlay = resolve; }); },
    pause() { actions.push('pause'); },
    ...(callback && { requestVideoFrameCallback(done) { presented = done; return 0; },
      cancelVideoFrameCallback(id) { assert.equal(id, 0); presented = null; } })
  };
  const track = { getSettings: () => ({ displaySurface: 'browser' }), getCaptureHandle: () => ({ handle }),
    addEventListener() {}, stop() { actions.push('stop'); }, cropTo() {} };
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
  const capture = runInNewContext(source, {
    location: { origin: 'https://notebook.example.org' }, crypto: { randomUUID: () => 'this-tab' },
    window: { innerWidth: 300, innerHeight: 200, addEventListener() {} },
    navigator: { ...navigator, mediaDevices: { setCaptureHandleConfig(c) { handle = c.handle; },
      getDisplayMedia() { actions.push('permission'); return stream; } } },
    document: { body: { classList: { add() {}, remove() {} } },
      createElement(tag) { return tag === 'video' ? video : { getContext: () => ({
        drawImage() {}, getImageData: () => ({ data: blankFirst && actions.filter(x => x === 'read').length === 1 ?
          [0, 0, 0, 255, 0, 0, 0, 255] : [0, 0, 0, 255, 255, 255, 255, 255] }) }) }; } },
    requestAnimationFrame(done) { queueMicrotask(done); },
    setTimeout(fn, ms) { timers.set(++timerId, { fn, ms }); return timerId; }, clearTimeout(id) { timers.delete(id); },
    CropTarget: softwareCrop ? undefined : { fromElement: () => ({}) },
    createImageBitmap: (_, x, y, width, height) => ({ width, height, close() {} }),
    ImageCapture: class { grabFrame() {
      actions.push('read');
      if (failedReads-- > 0) return Promise.reject();
      return { ...viewport, close() {} };
    } }
  });
  function fire(testDelay) {
    const entry = [...timers.entries()].find(([, { ms }]) => testDelay(ms));
    assert.ok(entry, 'expected scheduled timer');
    timers.delete(entry[0]);
    entry[1].fn();
  }
  return { capture, actions, video, timers, grab: () => capture.grabPreview(frame, viewport),
    play: () => resolvePlay(), present: () => presented(), shortTimer: () => fire(ms => ms < 500),
    deadline: () => fire(ms => ms === 5000) };
}

function drawable(video) {
  Object.assign(video, { readyState: 2, videoWidth: 300, videoHeight: 200 });
}

test('a reasonless cold frame rejection gets one bounded retry and a useful failure', async () => {
  for (const failedReads of [1, 2]) {
    const h = harness({ failedReads });
    const result = h.grab();
    await turn(); h.play(); await turn(); drawable(h.video); h.present();
    if (failedReads === 1) (await result).close();
    else await assert.rejects(result, /browser could not capture/);
    assert.deepEqual(h.actions, ['permission', 'play', 'read', 'read', 'pause']);
    assert.equal(h.timers.size, 0);
  }
});

test('the first still waits for play and a delivered frame; subsequent stills reuse the permission and warm track', async () => {
  const h = harness();
  const first = h.grab();
  await turn();
  drawable(h.video);
  assert.deepEqual(h.actions, ['permission', 'play']);
  assert.equal(h.video.muted && h.video.playsInline, true);
  h.play();
  await turn();
  assert.ok(!h.actions.includes('read'), 'play alone is not a presented frame');
  h.present();
  (await first).close();
  (await h.grab()).close();
  assert.deepEqual(h.actions, ['permission', 'play', 'read', 'pause', 'read']);
  assert.equal(h.video.srcObject, null);
  assert.equal(h.timers.size, 0);
});

test('fallback requires current data and both dimensions even without a frame callback', async () => {
  for (const callback of [false, true]) {
    const h = harness({ callback });
    const first = h.grab();
    await turn(); h.play(); await turn();
    Object.assign(h.video, { readyState: 1, videoWidth: 300, videoHeight: 200 });
    if (callback) h.present();
    h.shortTimer(); await turn();
    assert.ok(!h.actions.includes('read'));
    Object.assign(h.video, { readyState: 2, videoWidth: 0 });
    h.shortTimer(); await turn();
    assert.ok(!h.actions.includes('read'));
    Object.assign(h.video, { videoWidth: 300, videoHeight: 0 });
    h.shortTimer(); await turn();
    assert.ok(!h.actions.includes('read'));
    drawable(h.video);
    h.shortTimer(); (await first).close();
    assert.equal(h.actions.filter(x => x === 'read').length, 1);
    assert.equal(h.timers.size, 0);
  }
});

test('a readiness timeout releases the player and retries the same permission, but not the failed warmup', async () => {
  const h = harness();
  const failed = h.grab();
  await turn(); h.play(); await turn(); h.deadline();
  await assert.rejects(failed, /could not capture/);
  assert.equal(h.video.srcObject, null);
  assert.equal(h.timers.size, 0);
  const next = h.grab();
  await turn(); h.play(); await turn(); drawable(h.video); h.present(); (await next).close();
  assert.deepEqual(h.actions, ['permission', 'play', 'pause', 'play', 'read', 'pause']);
});

test('ending sharing mid-warmup never publishes a stale frame and a new grant warms up again', async () => {
  const h = harness();
  const pending = h.grab();
  await turn(); h.play(); await turn();
  h.capture.stopCapture();
  drawable(h.video); h.present();
  await assert.rejects(pending, /sharing ended/);
  assert.ok(!h.actions.includes('read'));
  const next = h.grab();
  await turn(); h.play(); await turn(); h.present(); (await next).close();
  assert.equal(h.actions.filter(x => x === 'permission').length, 2);
});

test('an initial blank preview is re-read once within the same grant, including software-cropped frames', async () => {
  for (const softwareCrop of [true, false]) {
    const h = harness({ softwareCrop, blankFirst: true });
    const first = h.grab();
    await turn(); h.play(); await turn(); drawable(h.video); h.present();
    (await first).close();
    assert.deepEqual(h.actions, ['permission', 'play', 'read', 'read', 'pause']);
  }
});

test('unsupported mobile clients never prompt, even when capture methods are exposed', async () => {
  for (const n of [{ userAgentData: { mobile: true } }, { userAgent: 'Linux; Android 14' },
    { userAgent: 'iPhone OS 18_0' }, { userAgent: 'iPad' }, { userAgent: 'iPod' },
    { platform: 'MacIntel', maxTouchPoints: 5 }, { userAgent: 'Macintosh', maxTouchPoints: 5 }]) {
    const h = harness({ navigator: n });
    assert.equal(h.capture.canCapturePreview(), false);
    await assert.rejects(h.grab(), /desktop browser/);
    assert.deepEqual(h.actions, []);
  }
  for (const n of [{ userAgent: 'Windows NT 10.0', maxTouchPoints: 10 },
    { platform: 'MacIntel', maxTouchPoints: 0 }]) {
    assert.equal(harness({ navigator: n }).capture.canCapturePreview(), true);
  }
});
