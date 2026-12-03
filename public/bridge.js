const { WebSocket } = require('ws');
const { init, parse } = require('es-module-lexer');
const { selectSource, hostSource, decodePreviewPath } = require('./bridge-host');

const maxResponse = 16 * 1024 * 1024;

async function main() {
  if (Number(process.versions.node.split('.')[0]) < 22 || typeof fetch !== 'function') {
    throw new Error('SiteNote requires Node.js 22 or newer. Install it and retry.');
  }
  await init();
  // The downloaded bridge runs as a script or through the existing node -e launcher.
  const [mode, ...args] = process.argv.slice(process.argv[1] === __filename ? 2 : 1);
  const takesPath = mode === '--file' || mode === '--dir';
  const hosted = takesPath || mode === '--pick';
  const [target, key, backend] = takesPath ? args : [undefined, ...args];
  const validPort = /^\d+$/.test(mode) && Number(mode) >= 1 && Number(mode) <= 65535;
  if ((!hosted && !validPort) || (takesPath && !target) || !key || !backend) {
    throw new Error('Copy a new bridge command from the review notebook.');
  }
  let origin;
  try { origin = new URL(backend); }
  catch { throw new Error('Invalid notebook URL. Copy the command again and use https:// without a backslash.'); }
  if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))) {
    throw new Error('Use HTTPS for a hosted notebook.');
  }
  const source = hosted ? await selectSource(mode, target) : null;
  let session = await fetch(new URL('/api/dev/bridge', origin), {
    headers: { Authorization: 'Bearer ' + key }, redirect: 'error', signal: AbortSignal.timeout(10000)
  });
  if (session.status === 404) {
    await session.body?.cancel();
    session = await fetch(new URL('/api/session/' + encodeURIComponent(key), origin), { signal: AbortSignal.timeout(10000) });
  }
  if (!session.ok) throw new Error('Could not open the review session (HTTP ' + session.status + ').');
  const { role, previewId } = await session.json();
  if (role !== 'owner' || !previewId) throw new Error('Use the developer link for a local review to connect a bridge.');
  const endpoint = new URL('/relay/' + previewId, origin);
  endpoint.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';
  const server = source && await hostSource(source);
  const port = server ? server.address().port : mode;
  const local = new URL('http://127.0.0.1:' + port);
  function closeServer() {
    server?.close();
    server?.closeAllConnections();
  }
  let socket, retry;
  let closing = false;
  const requests = new Map();

  function rebase(value, prefix) {
    if (/^\/(?![\/\\])/.test(value)) return prefix + value;
    if (/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i.test(value)) {
      const target = new URL(value);
      if (target.port === local.port) return prefix + target.pathname + target.search + target.hash;
    }
    return value;
  }
  function rewriteCss(css, prefix) {
    return css.replace(/(url\(\s*['"]?|@import\s+['"])(\/(?!\/)[^\s'")]+)/gi,
      (_, start, value) => start + rebase(value, prefix));
  }
  function rewriteModules(source, prefix) {
    let imports;
    try { imports = parse(source)[0]; } catch { return source; }
    for (const item of imports.reverse()) {
      if (!item.specifier || !/^\/(?![\/\\])/.test(item.specifier)) continue;
      const start = item.start + (item.type === 'dynamic' ? 1 : 0);
      const end = item.end - (item.type === 'dynamic' ? 1 : 0);
      source = source.slice(0, start) + rebase(item.specifier, prefix) + source.slice(end);
    }
    return source;
  }
  function rewriteHtml(html, prefix) {
    const tags = /<!--[\s\S]*?-->|<(script|style)\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/\1\s*>|<([a-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
    function rewriteAttrs(attributes) {
      return attributes.replace(/(\s(?:src|href|action|formaction|poster|data|srcset|style)\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/gi,
        (all, name, quoted) => {
          const quote = /^[\x22\x27]/.test(quoted) ? quoted[0] : '';
          const value = quote ? quoted.slice(1, -1) : quoted;
          if (/^\s*style\b/i.test(name)) return name + quote + rewriteCss(value, prefix) + quote;
          const next = /^\s*srcset\b/i.test(name)
            ? value.replace(/(^|,\s*)(\/(?!\/)[^\s,]+)/g, (_, start, url) => start + rebase(url, prefix))
            : rebase(value, prefix);
          return name + quote + next + quote;
        });
    }
    html = html.replace(tags, (tag, raw, rawAttrs, content, name, attrs) => {
      if (raw) {
        if (raw.toLowerCase() === 'style') content = rewriteCss(content, prefix);
        else if (/\btype\s*=\s*["']module["']/i.test(rawAttrs)) content = rewriteModules(content, prefix);
        else if (/^\s*\(?self\.__next_f\b/.test(content)) {
          // Next.js encodes startup chunks and preloads as escaped strings in its hydration data.
          content = content.replace(/(\\")\/_next\/static\//g, '$1' + prefix + '/_next/static/');
        }
        return '<' + raw + rewriteAttrs(rawAttrs) + '>' + content + '</' + raw + '>';
      }
      return name ? '<' + name + rewriteAttrs(attrs) + '>' : tag;
    });
    const anchorNamespace = prefix.endsWith('/' + previewId) ? '' : '?anchor=' + previewId;
    const helper = '<script src="' + prefix + '/__sitenote/preview-hook.js' + anchorNamespace + '"></script>';
    if (/<head(?:\s[^>]*)?>/i.test(html)) return html.replace(/<head(?:\s[^>]*)?>/i, '$&' + helper);
    const bodyEnd = html.toLowerCase().lastIndexOf('</body');
    return bodyEnd < 0 ? html + helper : html.slice(0, bodyEnd) + helper + html.slice(bodyEnd);
  }

  async function forward(message, signal) {
    const prefix = '/preview/' + (/^(?:[\w-]{24,32}|[\w-]{56})$/.test(message.previewAccessId ?? '') ? message.previewAccessId : previewId);
    if (hosted && !decodePreviewPath(message.path)) return { status: 403, headers: {}, body: '' };
    const url = new URL(message.path, local);
    if (url.origin !== local.origin || !/^\/(?![\/\\])/.test(message.path)) throw new Error('Invalid local preview path.');
    const options = {
      method: message.method,
      headers: message.headers,
      body: message.body ? Buffer.from(message.body, 'base64') : undefined,
      redirect: 'manual',
      signal
    };
    let response;
    try {
      response = await fetch(url, options);
    } catch (error) {
      if (hosted || error.cause?.code !== 'ECONNREFUSED') throw error;
      const ipv6 = new URL(url);
      ipv6.hostname = '[::1]';
      response = await fetch(ipv6, options);
    }
    const headers = Object.fromEntries(response.headers);
    delete headers['x-frame-options'];
    for (const name of ['content-security-policy', 'content-security-policy-report-only']) {
      if (headers[name]) {
        headers[name] = headers[name].split(',').map(policy =>
          policy.split(';').filter(part => !/^\s*frame-ancestors(?:\s|$)/i.test(part)).join(';')).join(',');
      }
    }
    if (headers.location) headers.location = rebase(new URL(headers.location, url).href, prefix);
    const chunks = [];
    let size = 0;
    if (response.body) {
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > maxResponse) throw new Error('Preview response exceeds 16 MiB.');
        chunks.push(chunk);
      }
    }
    let body = Buffer.concat(chunks);
    if (response.status !== 206 && /^text\/html\b/i.test(headers['content-type'] || '') && message.method !== 'HEAD') {
      body = Buffer.from(rewriteHtml(body.toString('utf8'), prefix));
      headers['content-type'] = 'text/html; charset=utf-8';
    } else if (response.status !== 206 && /^text\/css\b/i.test(headers['content-type'] || '')) {
      body = Buffer.from(rewriteCss(body.toString('utf8'), prefix));
    } else if (response.status !== 206 && /^(?:text|application)\/(?:x-)?javascript\b/i.test(headers['content-type'] || '')) {
      let source = rewriteModules(body.toString('utf8'), prefix);
      if (url.pathname.startsWith('/_next/static/chunks/')) {
        // Turbopack uses this path to match loaded scripts with the chunks it is waiting for.
        source = source.replace(/(\bconst CHUNK_BASE_PATH\s*=\s*["'])\/_next\/(?=["'])/, '$1' + prefix + '/_next/');
        if (source.includes('/_next/webpack-hmr')) {
          // The HTTP relay cannot reconnect this dev socket. Keep Next's close
          // handler, but drop its retry loop and the reload at the retry limit.
          source = source.replace(
            /(\bfunction handleDisconnect\(\)\s*\{\s*newWebSocket\.onerror = null;\s*newWebSocket\.onclose = null;\s*newWebSocket\.close\(\);)\s*reconnections\+\+;\s*(?:\/\/[^\n]*\s*)?if \(reconnections > [\w.]*WEB_SOCKET_MAX_RECONNECTIONS\) \{[^}]*\}\s*clearTimeout\(timer\);\s*(?:\/\/[^\n]*\s*)?timer = setTimeout\(init,[^\n]+\);/g,
            '$1'
          );
        }
      }
      body = Buffer.from(source);
    }
    if (body.length > maxResponse) throw new Error('Preview response exceeds 16 MiB.');
    return { status: response.status, headers, body: body.toString('base64') };
  }

  function connect() {
    let rejected = false;
    socket = new WebSocket(endpoint, { headers: { Authorization: 'Bearer ' + key }, handshakeTimeout: 10000, maxPayload: 8 * 1024 * 1024 });
    socket.on('message', async raw => {
      const message = JSON.parse(raw);
      if (message.type === 'ready') {
        console.log('Preview connected. Keep this terminal open during the review.');
        return;
      }
      if (message.type === 'cancel') {
        requests.get(message.id)?.abort();
        return;
      }
      if (message.type !== 'request') return;
      const controller = new AbortController();
      requests.set(message.id, controller);
      let reply;
      try {
        reply = await forward(message, controller.signal);
      } catch (error) {
        const text = error.cause?.code === 'ECONNREFUSED'
          ? 'No local website responded on port ' + port + '.' : 'Local preview failed: ' + error.message;
        reply = { status: 502, upstreamError: true, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: Buffer.from(text).toString('base64') };
      } finally {
        requests.delete(message.id);
      }
      if (socket.readyState === WebSocket.OPEN && !controller.signal.aborted) {
        socket.send(JSON.stringify({ id: message.id, ...reply }), error => { if (error) socket.terminate(); });
      }
    });
    let alive = true;
    socket.on('pong', () => { alive = true; });
    const heartbeat = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, 15000).unref();
    socket.on('error', error => {
      if (closing) return;
      rejected = /Unexpected server response: (401|403)/.test(error.message);
      console.error('Bridge connection failed: ' + error.message);
    });
    socket.on('close', (code, reason) => {
      clearInterval(heartbeat);
      for (const request of requests.values()) request.abort();
      requests.clear();
      if (!closing && code !== 1000 && !rejected) {
        console.error('Bridge disconnected. Retrying in 2 seconds.');
        retry = setTimeout(connect, 2000);
      } else {
        closeServer();
        if (rejected) process.exitCode = 1;
        if (reason.length) console.log(reason.toString());
        if (process.connected) process.disconnect();
      }
    });
  }
  const close = () => {
    closing = true;
    clearTimeout(retry);
    closeServer();
    if (socket?.readyState === WebSocket.CONNECTING) socket.terminate();
    else if (socket?.readyState === WebSocket.OPEN) socket.close(1000);
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, close);
  if (process.send) process.once('disconnect', close);
  connect();
}

main().catch(error => { console.error('Bridge failed: ' + error.message); process.exitCode = 1; });
