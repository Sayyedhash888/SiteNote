const { test } = require('node:test');
const assert = require('node:assert/strict');
const { localPreviewPath, scopedPreviewLocation, stripFrameAncestors } = require('../preview-navigation');

test('local preview URL handling normalizes relative paths but never changes the configured target', () => {
  const prefix = '/preview/current';
  const local = new URL('http://127.0.0.1:8000/');
  const page = new URL('/nested/page?old=1', local);
  const localPath = value => localPreviewPath(value, page, local, prefix);
  assert.equal(localPath('../index?new=2#part'), prefix + '/index?new=2#part');
  assert.equal(localPath('/nested/%2e%2e/index'), prefix + '/index');
  assert.equal(localPath('/asset.v2.css?key=a%2Fb'), prefix + '/asset.v2.css?key=a%2Fb');
  assert.equal(localPath('//localhost:8000/alias'), prefix + '/alias');
  assert.equal(localPath('http://[::1]:8000/alias'), prefix + '/alias');
  for (const reference of ['//localhost:8001/other', 'https://localhost:8000/', '//external.example/', 'http://user@localhost:8000/', 'data:text/plain,no', 'bad\npath']) {
    assert.equal(localPath(reference), null);
  }
});

test('relay redirect headers stay in the current preview and other CSP directives remain', () => {
  const prefix = '/preview/current';
  const request = new URL('https://notes.example' + prefix + '/nested/page?q=1');
  const location = value => scopedPreviewLocation(value, request, prefix);
  assert.equal(location('../next#part'), prefix + '/next#part');
  assert.equal(location('?q=2#part'), prefix + '/nested/page?q=2#part');
  assert.equal(location('https://notes.example' + prefix + '/next'), prefix + '/next');
  assert.equal(location('/%2E%2E/route'), prefix + '/route');
  for (const reference of ['//external.example/', '/preview/other/', 'https://notes.example/api/me', 'data:text/plain,no', 'bad\r\nheader']) {
    assert.equal(location(reference), null);
  }
  assert.equal(stripFrameAncestors("default-src 'none'; frame-ancestors 'none'; connect-src 'self', FRAME-ANCESTORS 'self'; img-src data:"),
    "default-src 'none'; connect-src 'self', img-src data:");
});

test('relative redirect normalization retains the same preview across path depths and encoded components', () => {
  const prefix = '/preview/capability';
  for (const basePath of ['/', '/one', '/one/', '/one/two/', '/one/two/page']) {
    const request = new URL('https://notes.example' + prefix + basePath + '?original=1');
    const local = new URL('http://127.0.0.1' + basePath + '?original=1');
    for (const reference of ['next', '../next', '../../next', './manual%2Ev2', 'pages/../next', '?new=a%2Bb#section', '#footnote']) {
      const expected = new URL(reference, local);
      assert.equal(scopedPreviewLocation(reference, request, prefix),
        prefix + expected.pathname + expected.search + expected.hash, basePath + ' / ' + reference);
    }
  }
});
