const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');
const fs = require('node:fs');
const vm = require('node:vm');
const { WebSocketServer } = require('ws');

function commandFor(path) {
  const source = fs.readFileSync('public/app.js', 'utf8');
  const fn = source.slice(source.indexOf('function updateCommand()'), source.indexOf("$('bridge-source').onchange"));
  const elements = {
    'bridge-source': { querySelector: () => ({ value: 'file' }) },
    'bridge-file-kind': { value: '--file' }, 'bridge-path': { value: path },
    'bridge-port': { valueAsNumber: 1234 }
  };
  const context = { $: id => elements[id] ??= {}, TextEncoder, btoa, location: { origin: 'http://127.0.0.1:1234' }, key: 'test-key' };
  vm.runInNewContext(fn + '\nupdateCommand()', context);
  return elements.command.value;
}

test('generated launcher preserves POSIX and Windows paths through node -e argv', async () => {
  for (const path of ['/Users/name/Desktop/a folder/café & $x.html', 'C:\\Users\\Name\\Desktop\\café & $x.html']) {
    const command = commandFor(path);
    const match = /^node -e "([^"]+)" -- (--file) ([^ ]+) ([^ ]+) "([^"]+)"$/.exec(command);
    assert.ok(match, command);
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
