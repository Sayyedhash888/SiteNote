const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { request } = require('node:http');
const { mkdtemp, mkdir, writeFile, rm, symlink, realpath } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { pathToFileURL } = require('node:url');
const { hostSource, selectSource } = require('../public/bridge-host');

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'sitenote-bridge-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function start(t, mode, path) {
  const server = await hostSource(await selectSource(mode, path));
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const { address, port } = server.address();
  assert.equal(address, '127.0.0.1');
  assert.ok(port > 0);
  return { port, get: (route, options) => fetch(`http://127.0.0.1:${port}${route}`, options) };
}

// Node's raw HTTP path preserves dot segments that a browser URL can normalize.
function rawGet(port, path) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path }, response => {
      response.resume();
      resolve(response.statusCode);
    });
    req.once('error', reject);
    req.end();
  });
}

test('bridge CLI rejects unsupported formats before connecting', () => {
  for (const suffix of ['fig', 'pptx']) {
    const { status, stderr } = spawnSync(process.execPath,
      ['public/bridge.js', '--file', `design.${suffix}`, 'owner-key', 'http://127.0.0.1:1'], { encoding: 'utf8', timeout: 6000 });
    assert.equal(status, 1);
    assert.match(stderr, /Unsupported format\. Export PPT, Doc, or Figma files as PDF first for pixel-exact rendering\./);
  }
});

test('file and folder modes resolve quoted paths with spaces and apostrophes', async t => {
  const root = await temporary(t);
  const folder = join(root, "Hashir's Site");
  await mkdir(folder);
  const file = join(folder, 'index.html');
  await writeFile(file, '<h1>Quoted path</h1>');
  const { get: getFile } = await start(t, '--file', '  "' + file + '"  ');
  assert.match(await (await getFile('/')).text(), /Quoted path/);
  const { get: getFolder } = await start(t, '--dir', "  \"' " + folder + " '\"  ");
  assert.match(await (await getFolder('/')).text(), /Quoted path/);
});

test('bridge resolves local file URLs and expands tilde against the runtime home', async t => {
  const home = await temporary(t);
  const folder = join(home, 'Desktop', 'demo site');
  await mkdir(folder, { recursive: true });
  const file = join(folder, 'index.html');
  await writeFile(file, '<h1>Home fixture</h1>');
  const { get } = await start(t, '--file', pathToFileURL(file).href);
  assert.match(await (await get('/')).text(), /Home fixture/);

  for (const [mode, input, expected] of [
    ['--file', String.raw`~/Desktop/demo\ site/index.html`, file],
    ['--dir', '~', home]
  ]) {
    const child = spawnSync(process.execPath, ['-e',
      "require('./public/bridge-host').selectSource(process.argv[1], process.argv[2]).then(source => console.log(source.root)).catch(error => { console.error(error.message); process.exitCode = 1; })",
      '--', mode, input], { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout.trim(), await realpath(expected));
  }
});

test('canonical folder aliases work and Finder metadata stays private', async t => {
  const fixture = await temporary(t);
  const real = join(fixture, 'real');
  const alias = join(fixture, 'alias');
  const outside = join(fixture, 'outside');
  await mkdir(real);
  await mkdir(outside);
  await writeFile(join(real, 'index.html'), '<h1>Inside</h1>');
  await writeFile(join(real, '.DS_Store'), 'metadata');
  await writeFile(join(real, '._index.html'), 'metadata');
  await writeFile(join(outside, 'index.html'), 'private');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  await symlink(real, alias, linkType);
  await symlink(outside, join(real, 'escape'), linkType);
  const { get } = await start(t, '--dir', alias);
  assert.match(await (await get('/')).text(), /Inside/);
  assert.equal((await get('/escape/index.html')).status, 403);
  for (const route of ['/.DS_Store', '/%2eDS_Store', '/._index.html']) {
    assert.equal((await get(route)).status, 404);
  }
});

test('folder mode serves the index and assets on ephemeral loopback', async t => {
  const root = await temporary(t);
  await mkdir(join(root, 'assets'));
  await writeFile(join(root, 'index.html'), '<link rel="stylesheet" href="/assets/site.css"><h1>Static preview</h1>');
  await writeFile(join(root, 'assets', 'site.css'), 'body { color: black; }');
  await writeFile(join(root, 'assets', 'site.mjs'), 'export const ready = true;');
  const { get } = await start(t, '--dir', root);
  const index = await get('/');
  assert.match(index.headers.get('content-type'), /^text\/html\b/);
  assert.match(await index.text(), /Static preview/);
  const css = await get('/assets/site.css');
  assert.match(css.headers.get('content-type'), /^text\/css\b/);
  assert.equal(await css.text(), 'body { color: black; }');
  const js = await get('/assets/site.mjs', { method: 'HEAD' });
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /^application\/javascript\b/);
  assert.equal(await js.text(), '');
  assert.equal((await get('/', { method: 'POST' })).status, 405);
});

test('folder mode blocks traversal, encoded separators, and symlinks outside the root', async t => {
  const fixture = await temporary(t);
  const root = join(fixture, 'site');
  const outside = join(fixture, 'outside');
  await mkdir(root);
  await mkdir(outside);
  await writeFile(join(fixture, 'secret.txt'), 'fixture secret');
  await writeFile(join(outside, 'secret.txt'), 'outside the shared folder');
  await symlink(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const { port } = await start(t, '--dir', root);
  for (const route of ['/../secret.txt', '/%2e%2e/secret.txt', '/%2e%2e%2fsecret.txt', '/%2e%2e%5csecret.txt', '/linked/secret.txt']) {
    assert.ok([403, 404].includes(await rawGet(port, route)), route);
  }
});

test('file mode wraps PDFs and images, preserves bytes, and excludes neighbors', async t => {
  const root = await temporary(t);
  await writeFile(join(root, 'neighbor.html'), '<h1>Private neighbor</h1>');
  for (const [extension, type, title, content] of [
    ['pdf', 'application/pdf', 'PDF preview', Buffer.from('%PDF-1.7\nfixture')],
    ['png', 'image/png', 'Image preview', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])]
  ]) {
    const file = join(root, 'selected.' + extension);
    await writeFile(file, content);
    const { get } = await start(t, '--file', file);
    const page = await get('/');
    assert.match(page.headers.get('content-type'), /^text\/html\b/);
    assert.match(await page.text(), new RegExp(title));
    const viewer = await get('/__sitenote_viewer.js');
    assert.equal(viewer.status, 200);
    assert.match(await viewer.text(), /canvas/);
    const bytes = await get('/__file');
    assert.equal(bytes.headers.get('content-type'), type);
    assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), content);
    assert.equal((await get('/neighbor.html')).status, 404);
    if (extension === 'pdf') {
      const range = await get('/__file', { headers: { Range: 'bytes=0-3' } });
      assert.equal(range.status, 206);
      assert.equal(range.headers.get('content-range'), `bytes 0-3/${content.length}`);
      assert.equal(await range.text(), '%PDF');
      const worker = await get('/__sitenote_pdf/build/pdf.worker.min.mjs', { method: 'HEAD' });
      assert.equal(worker.status, 200);
      assert.match(worker.headers.get('content-type'), /^application\/javascript\b/);
    } else {
      assert.equal((await get('/__sitenote_pdf/build/pdf.worker.min.mjs')).status, 404);
    }
  }
});
