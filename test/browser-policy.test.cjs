const { test } = require('node:test');
const assert = require('node:assert/strict');

test('browser destination policy rejects non-public IPs, Docker subnets, schemes, mixed DNS and rebinding', async () => {
  const { networkPolicy } = await import('../services/sitenote-browser/network-policy.mjs');
  let answers = ['93.184.216.34'];
  const check = networkPolicy({ docker: ['11.7.0.0/16'], resolve: async () => answers.map(address => ({ address })) });
  for (const host of ['localhost', '127.1', '10.1.2.3', '172.18.0.3', '192.168.1.1', '169.254.169.254',
    '11.7.1.1', '[::1]', '[::ffff:127.0.0.1]', '[fe90::1]', '[fc00::2]', '[fd01::1]']) {
    await assert.rejects(check('https://' + host), /Blocked/);
  }
  for (const scheme of ['file', 'ftp', 'ws', 'wss', 'data']) await assert.rejects(check(scheme + '://public.test'), /Blocked/);
  const initial = await check('https://public.test');
  answers.push('172.18.0.1');
  await assert.rejects(check('https://public.test'), /Blocked/);
  answers = ['10.0.0.1'];
  await assert.rejects(check('https://public.test'), /Blocked/);
  assert.equal(initial.address, '93.184.216.34');
});

test('isolated egress denies changed DNS, private redirects, and internal CONNECT before dialing', async t => {
  const http = require('node:http');
  const net = require('node:net');
  const { once } = require('node:events');
  const { networkPolicy } = await import('../services/sitenote-browser/network-policy.mjs');
  const { browserEgress } = await import('../services/sitenote-browser/egress.mjs');
  let answer = '93.184.216.34';
  const destination = networkPolicy({ resolve: async () => [{ address: answer }] });
  await destination('https://fixture.test');
  answer = '172.18.0.1';
  const proxy = browserEgress({ peer: '127.0.0.1', destination });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  t.after(() => proxy.close());
  const port = proxy.address().port;
  // No test ever opens a connection outside this process.
  const outbound = [];
  t.mock.method(http, 'request', opts => { outbound.push(opts.hostname); throw Error(); });
  t.mock.method(net, 'connect', (_, ip) => { outbound.push(ip); throw Error(); });
  async function denied(requestLine) {
    const socket = net.createConnection(port, '127.0.0.1');
    socket.write(requestLine + ' HTTP/1.1\r\nHost: fixture.test\r\nConnection: close\r\n\r\n');
    const [reply] = await once(socket, 'data');
    socket.destroy();
    assert.match(reply.toString(), /^HTTP\/1.1 403/);
  }
  await denied('GET http://fixture.test/');
  await denied('CONNECT fixture.test:443');
  await denied('GET http://169.254.169.254/');
  await denied('CONNECT [fe80::1]:443');
  assert.deepEqual(outbound, []);
  answer = '93.184.216.34';
  // The mock dial raises before any real connection. Only numeric addresses reach it.
  await denied('GET http://fixture.test/');
  await denied('CONNECT fixture.test:443');
  assert.deepEqual(outbound, [answer, answer]);
});

test('socket-only egress never accepts an IP peer, even on loopback', async t => {
  const http = require('node:http');
  const { once } = require('node:events');
  const { browserEgress } = await import('../services/sitenote-browser/egress.mjs');
  let calls = 0;
  const proxy = browserEgress({ peer: 'unix', destination: async () => { calls++; throw Error(); } });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  t.after(() => proxy.close());
  const [reply] = await once(http.get({
    host: '127.0.0.1', port: proxy.address().port, path: 'http://fixture.test/', agent: false
  }), 'response');
  reply.resume();
  assert.equal(reply.statusCode, 403);
  assert.equal(calls, 0);
});
