const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');
const fs = require('node:fs');
const vm = require('node:vm');
const { WebSocketServer } = require('ws');
const { bridgeCommand } = require('../public/notebook-normalize.mjs');

function commandFor(path) {
  const source = fs.readFileSync('public/app.js', 'utf8');
  const fn = source.slice(source.indexOf('function updateCommand('), source.indexOf("$('bridge-port').oninput"));
  const elements = {
    'bridge-file-kind': { value: '--file' }, 'bridge-path': { value: path },
    'bridge-port': { valueAsNumber: 1234 }
  };
  const context = { $: id => elements[id] ??= {}, state: { source: 'file' }, TextEncoder, btoa, URL, bridgeCommand,
    location: { origin: 'http://127.0.0.1:1234' }, key: 'test-key' };
  vm.runInNewContext(fs.readFileSync('public/bridge-path.js', 'utf8'), context);
  vm.runInNewContext(fn, context);
  const field = elements['bridge-path'];
  field.oninput({ type: 'input', inputType: 'insertFromPaste', currentTarget: field });
  return { command: elements.command.value, path: field.value };
}

test('generated launcher preserves POSIX and Windows paths through node -e argv', async () => {
  for (const path of ['/Users/name/Desktop/a folder/café & $x.html', 'C:\\Users\\Name\\Desktop\\café & $x.html']) {
    const { command } = commandFor(path);
    const match = /^node -e "([^"]+)" -- (--file) ([^ ]+) ([^ ]+) "([^"]+)"$/.exec(command);
    assert.ok(match, command);
    for (const quoted of command.matchAll(/"([^"]*)"/g)) {
      assert.doesNotMatch(quoted[1], /[\x24\x60!]/, 'Shell expansion hazard in a double-quoted argument');
    }
    const [, script, mode, encoded, token, origin] = match;
    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', "global.fetch=async()=>({ok:true,text:async()=>\"console.log(JSON.stringify(process.argv.slice(1)))\"});" + script, '--', mode, encoded, token, origin]);
      let out = '', err = '';
      child.stdout.on('data', data => out += data);
      child.stderr.on('data', data => err += data);
      child.on('error', reject);
      child.on('exit', code => code ? reject(Error(err)) : resolve(JSON.parse(out)));
    });
    assert.deepEqual(result, ['--file', path, token, origin]);
  }
});

test('pasted paths are cleaned in the field and before launcher encoding', () => {
  for (const [pasted, expected] of [
    [String.raw`/Users/alex/My\ Projects/Site\ \(v2\)/index.html`, '/Users/alex/My Projects/Site (v2)/index.html'],
    [String.raw`./a\&b\;\[c\]\$\#\'\".html`, "./a&b;[c]$#'\".html"],
    ['  "/Users/alex/My Site/index.html"  ', '/Users/alex/My Site/index.html'],
    ["  '/Users/alex/My Site/index.html'  ", '/Users/alex/My Site/index.html'],
    ['file:///Users/alex/My%20Site/index.html', '/Users/alex/My Site/index.html'],
    ['file:///C:/My%20Site/index.html', 'C:\\My Site\\index.html'],
    [String.raw`~/Desktop/My\ Site/index.html`, '~/Desktop/My Site/index.html'],
    ['/Users/alex/Screenshot 2026-11-30 at 10.15.00\u202fAM.png', '/Users/alex/Screenshot 2026-11-30 at 10.15.00\u202fAM.png'],
    [String.raw`\\server\share\site\index.html`, String.raw`\\server\share\site\index.html`],
    ['"D:\\Hermes\\hatale-gallery.html"', 'D:\\Hermes\\hatale-gallery.html'],
    ['"C:\\Users\\USER\\My Folder\\index.html"', 'C:\\Users\\USER\\My Folder\\index.html'],
    ["  '/tmp/my site/index.html'  ", '/tmp/my site/index.html'],
    ["D:\\Hashir's Site\\index.html", "D:\\Hashir's Site\\index.html"],
    [String.raw`  "' /tmp/my site/index.html '"  `, '/tmp/my site/index.html'],
    ['"C:\\mixed\\index.html\'', '"C:\\mixed\\index.html\'']
  ]) {
    const { command, path } = commandFor(pasted);
    const encoded = / -- --file (\S+) /.exec(command)?.[1];
    assert.ok(encoded, command);
    assert.deepEqual([path, Buffer.from(encoded, 'base64').toString()], [expected, expected]);
  }
});

test('bridge reconnects after a dropped socket using the same owner credential', { timeout: 12000 }, async t => {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ role: 'owner', previewId: 'preview' }));
  });
  const ws = new WebSocketServer({ server });
  let connections = 0;
  let resolveReconnected;
  const reconnected = new Promise(resolve => { resolveReconnected = resolve; });
  ws.on('connection', (socket, req) => {
    assert.equal(req.headers.authorization, 'Bearer owner-key');
    connections++;
    socket.send(JSON.stringify({ type: 'ready' }));
    if (connections === 1) socket.terminate();
    else resolveReconnected();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const child = spawn(process.execPath, ['public/bridge.js', '1234', 'owner-key', `http://127.0.0.1:${server.address().port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    if (child.exitCode === null) { child.kill(); await once(child, 'exit'); }
    for (const socket of ws.clients) socket.terminate();
    await new Promise(resolve => ws.close(resolve));
    await new Promise(resolve => server.close(resolve));
  });
  await Promise.race([reconnected, once(child, 'exit').then(() => { throw Error('Bridge exited before reconnecting'); })]);
  assert.equal(connections, 2);
});

test('background setup reports an unreachable app port and exits', { timeout: 15000 }, async t => {
  const notebook = http.createServer((_req, res) => res.end(JSON.stringify({ role: 'owner', previewId: 'preview' })));
  notebook.listen(0, '127.0.0.1');
  await once(notebook, 'listening');
  t.after(() => notebook.close());
  const fixture = http.createServer();
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  const port = fixture.address().port;
  await new Promise(resolve => fixture.close(resolve));
  const child = spawn(process.execPath, ['public/bridge.js', '--background', String(port), 'owner-key',
    'http://127.0.0.1:' + notebook.address().port]);
  let output = '';
  child.stderr.on('data', chunk => { output += chunk; });
  assert.equal((await once(child, 'close'))[0], 1);
  assert.match(output, /Start the app on that port/);
  assert.ok(output.includes(String(port)));
});

test('background launcher reports a child download failure before IPC is ready', { timeout: 15000 }, async t => {
  let downloads = 0;
  const notebook = http.createServer((req, res) => {
    if (++downloads === 1) return res.end("require('./public/bridge.js')");
    res.writeHead(503).end();
  });
  notebook.listen(0, '127.0.0.1');
  await once(notebook, 'listening');
  t.after(() => notebook.close());
  const origin = 'http://127.0.0.1:' + notebook.address().port;
  const command = bridgeCommand('--background 3210', 'owner-key', origin);
  const child = spawn(process.execPath, ['-e', command.split("'")[1], '--', '--background', '3210', 'owner-key', origin]);
  let error = '';
  child.stderr.on('data', chunk => { error += chunk; });
  assert.equal((await once(child, 'close'))[0], 1);
  assert.match(error, /Bridge download failed: HTTP 503/);
  assert.doesNotMatch(error, /owner-key/);
});
