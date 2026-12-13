import http from 'node:http';
import net from 'node:net';
import { rmSync } from 'node:fs';
import { once } from 'node:events';
import { networkPolicy } from './network-policy.mjs';
import { browserEgress } from './egress.mjs';

const api = '/run/control/api.sock', decision = '/run/control/decision.sock';
const proxy = '/run/out/proxy.sock', dns = '/run/out/dns.sock';

export function listenLocal(server, path = api) {
  rmSync(path, { force: true });
  server.listen(path);
}

function forward(socketPath) {
  return net.createServer(client => {
    const upstream = net.connect(socketPath);
    client.on('error', () => client.destroy());
    upstream.on('error', () => upstream.destroy());
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
    client.pipe(upstream).pipe(client);
  });
}

async function read(stream, limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw Error('Payload too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function rpc(socketPath, body, signal) {
  return new Promise((resolve, reject) => {
    const req = http.request({ method: 'POST', path: '/', socketPath, signal, agent: false }, res => {
      read(res, 4194304).then(bytes => resolve({
        ok: res.statusCode === 200, json: () => JSON.parse(bytes.toString())
      }), reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

function broker(path, limit, handle) {
  listenLocal(http.createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/') throw Error('Invalid request');
      const result = await handle(await read(req, limit));
      res.end(JSON.stringify(result));
    } catch {
      res.writeHead(403).end();
    }
  }), path);
}

export function requestDecision({ body, signal }) {
  return rpc(decision, body, signal);
}

export async function startRenderer() {
  const listener = forward(proxy).listen(3128, '127.0.0.1');
  await once(listener, 'listening');
  return networkPolicy({
    docker: process.env.BROWSER_BLOCKED_CIDRS.split(','),
    resolve: async host => {
      const res = await rpc(dns, host, AbortSignal.timeout(5000));
      if (!res.ok) throw Error('Blocked DNS');
      return res.json();
    }
  });
}

if (process.argv[2] === 'gateway') {
  const target = new URL(process.env.DECISION_URL);
  broker(decision, 4194304, async body => {
    const res = await fetch(target, {
      method: 'POST', body, headers: { 'Content-Type': 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(15000)
    });
    console.log('decision', res.status);
    if (!res.ok) throw Error('Decision failed');
    return res.json();
  });
  forward(api).listen(3100, '0.0.0.0');
} else if (process.argv[2] === 'egress') {
  const destination = networkPolicy({ docker: process.env.BROWSER_BLOCKED_CIDRS.split(',') });
  broker(dns, 253, async bytes => {
    const host = bytes.toString();
    if (!/^[a-z0-9.-]+$/i.test(host)) throw Error('Invalid hostname');
    return [{ address: (await destination('https://' + host)).address }];
  });
  listenLocal(browserEgress({ peer: 'unix', destination: async raw => {
    try { return await destination(raw); }
    catch { console.warn('egress denied'); throw Error('Denied'); }
  } }), proxy);
}
