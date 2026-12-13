import http from 'node:http';
import net from 'node:net';

// This listener belongs on a dedicated internal browser network only.
// No default listener, client-selected upstream proxy, or system proxy.
export function browserEgress({ peer, destination }) {
  if ((peer !== 'unix' && !net.isIPv4(peer)) || typeof destination !== 'function') throw Error('Missing egress policy');
  function checkPeer(socket) {
    if (socket.remoteAddress !== (peer === 'unix' ? undefined : peer)) throw Error('Unexpected peer');
  }
  const proxy = http.createServer(async (req, res) => {
    try {
      checkPeer(req.socket);
      const { url, address } = await destination(req.url);
      if (url.protocol !== 'http:' || url.port || !net.isIP(address)) throw Error('Unsupported target');
      // Dial only the validated numeric IP. Never reuse the untrusted Host
      // header or ask a second resolver to look up the hostname.
      const headers = { ...req.headers, host: url.host, connection: 'close' };
      for (const name of ['proxy-authorization', 'proxy-connection', 'upgrade', 'keep-alive']) delete headers[name];
      const upstream = http.request({
        hostname: address, port: 80, path: url.pathname + url.search,
        method: req.method, headers, agent: false, timeout: 15000
      }, response => {
        res.writeHead(response.statusCode, response.headers);
        response.on('error', () => res.destroy());
        response.pipe(res);
      });
      upstream.on('timeout', () => upstream.destroy());
      upstream.on('error', () => res.headersSent ? res.destroy() : res.writeHead(502).end());
      res.on('close', () => upstream.destroy());
      req.pipe(upstream);
    } catch { res.writeHead(403).end(); }
  });
  proxy.on('connect', async (req, client, head) => {
    client.on('error', () => client.destroy());
    try {
      checkPeer(client);
      if (!/^(?:\[[0-9a-f:]+\]|[a-z0-9.-]+):443$/i.test(req.url)) throw Error('Invalid authority');
      const { address } = await destination('https://' + req.url);
      if (!net.isIP(address)) throw Error('No validated address');
      const upstream = net.connect(443, address);
      client.on('close', () => upstream.destroy());
      upstream.setTimeout(30000, () => upstream.destroy());
      upstream.on('error', () => client.destroy());
      upstream.on('close', () => client.destroy());
      upstream.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        upstream.pipe(client).pipe(upstream);
      });
    } catch { client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); }
  });
  proxy.on('upgrade', (_, socket) => socket.destroy());
  return proxy;
}
