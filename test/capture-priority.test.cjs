const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { buildSync } = require('esbuild');

const selectReviewCapture = vm.runInNewContext(
  fs.readFileSync('public/capture-priority.js', 'utf8') + '\nselectReviewCapture', {});

test('an eligible Live URL uses Cloud Render before a helper or tab picker, including mobile and retry', async () => {
  for (const mobile of [true, false]) {
    for (const retry of [true, false]) {
      const calls = [];
      const image = await selectReviewCapture({
        cloud: async () => { calls.push('cloud'); return 'cloud WebP'; },
        helper: () => { calls.push('page helper'); },
        // Android may expose a picker that fails at runtime.
        tab: () => { calls.push('tab picker'); if (mobile) throw Error('NotSupportedError'); },
        retry
      });
      assert.equal(image, 'cloud WebP');
      assert.deepEqual(calls, ['cloud']);
    }
  }
  await assert.rejects(selectReviewCapture({
    cloud: () => { throw Error('Cloud Render timed out'); },
    tab: () => assert.fail('cloud failure must not open a delayed tab picker')
  }), /timed out/);
});

test('local rooms try their helper; unsupported clients receive manual attachment guidance', async () => {
  assert.equal(await selectReviewCapture({ helper: async () => 'local image' }), 'local image');
  await assert.rejects(selectReviewCapture({
    helper: async () => { throw Error('Bridge unavailable'); }
  }), /Bridge unavailable.*Add a screenshot/);
  assert.equal(await selectReviewCapture({
    helper: () => assert.fail('a deliberate desktop retry needs immediate user activation'),
    tab: () => 'tab pixels', retry: true
  }), 'tab pixels');
});

test('Cloud Render PNG is decoded and encoded as WebP before it can be attached', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ioAAAAASUVORK5CYII=';
  const blob = new Blob(['RIFF-test-WEBP'], { type: 'image/webp' });
  const steps = [];
  const code = buildSync({ entryPoints: ['public/snapshot-encoding.js'], format: 'cjs', bundle: true, write: false }).outputFiles[0].text;
  const dom = { document: { createElement() {
    return { getContext: () => ({ fillRect() {}, drawImage(image) {
      assert.equal(image.src, 'data:image/png;base64,' + png);
      steps.push('draw PNG');
    } }), toBlob(callback, type) {
      steps.push(type);
      callback(blob);
    } };
  } }, FileReader: class {
    readAsDataURL(result) {
      assert.equal(result, blob);
      this.result = 'data:image/webp;base64,' + Buffer.from('RIFF-test-WEBP').toString('base64');
      this.onload();
    }
  }, module: { exports: {} } };
  vm.runInNewContext(code, dom);
  const image = { naturalWidth: 1, naturalHeight: 1, decode: async () => steps.push('decode PNG') };
  const result = await dom.module.exports.encodeCloudSnapshot(image, png, { width: 1, height: 1 });
  assert.equal(result.blob.type, 'image/webp');
  assert.match(result.url, /^data:image\/webp;base64,/);
  assert.deepEqual(steps, ['decode PNG', 'draw PNG', 'image/webp']);
});
