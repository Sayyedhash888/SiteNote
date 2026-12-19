const { WebSocket } = require('ws');
const { randomBytes } = require('node:crypto');
const { init, parse } = require('es-module-lexer');
const { rewriteRouterReads } = require('../preview-router');
const { selectSource, hostSource, decodePreviewPath } = require('./bridge-host');
const { navigationUrl, localPreviewPath, stripFrameAncestors } = require('../preview-navigation');
const { hmrTarget, hmrMaxFrame, hmrMaxChannels } = require('../bridge-hmr');

const maxResponse = 16 * 1024 * 1024;
const maxBuffered = 8 * 1024 * 1024;
const streamId = /^[\w-]{16,80}$/;
const portNumber = value => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 65535;

function notebookOrigin(value) {
  let origin;
  try { origin = new URL(value); }
  catch { throw new Error('Invalid notebook URL. Copy the command again and use https:// without a backslash.'); }
  if (origin.username || origin.password ||
      (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)))) {
    throw new Error('Use HTTPS for a hosted notebook.');
  }
  return origin;
}

async function checkBridge([port, key, backend, ...extra]) {
  if (!portNumber(port) || !key || !backend || extra.length) throw Error('Use --check PORT OWNER_KEY NOTEBOOK_URL.');
  const origin = notebookOrigin(backend);
  const started = performance.now();
  let local;
  for (const host of ['127.0.0.1', '[::1]']) {
    try {
      const response = await fetch('http://' + host + ':' + port + '/', {
        method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(2500)
      });
      local = { reachable: true, httpStatus: response.status, roundTripMs: Math.round(performance.now() - started),
        sendsFrameRestrictions: !!response.headers.get('x-frame-options') ||
          /(?:^|;)\s*frame-ancestors\b/i.test(response.headers.get('content-security-policy') || '') };
      break;
    } catch {}
  }
  local ??= { reachable: false };
  let hosted;
  try {
    const response = await fetch(new URL('/api/dev/bridge/health', origin), {
      headers: { Authorization: 'Bearer ' + key }, redirect: 'error', signal: AbortSignal.timeout(10000)
    });
    hosted = response.ok ? await response.json() : { httpStatus: response.status };
    if (!response.ok) await response.body?.cancel();
    if (!response.ok) process.exitCode = 1;
  } catch {
    hosted = { unreachable: true };
    process.exitCode = 1;
  }
  if (!local.reachable || hosted.tunnel?.reachable !== true) process.exitCode = 1;
  console.log(JSON.stringify({ local, hosted }));
}

// Wait for the authenticated relay handshake before releasing the terminal.
async function startBackground(args, scriptMode) {
  const port = args.length === 3 && /^\d+$/.test(args[0]);
  const path = args.length === 4 && ['--file', '--dir'].includes(args[0]);
  if (!port && !path) throw Error('Copy the background command for a port, file or folder from SiteNote.');
  const { spawn } = require('node:child_process');
  const entry = scriptMode ? [__filename] : [...process.execArgv, '--'];
  const child = spawn(process.execPath, [...entry, ...args], {
    detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env: { ...process.env, SITENOTE_BACKGROUND_START: '1' }
  });
  let timer, diagnostic = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', text => { diagnostic = (diagnostic + text).slice(-2048); });
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('Bridge startup timed out. Run the foreground bridge command to see its output.')), 30000);
      child.once('error', reject);
      child.once('close', (code, signal) => {
        const reason = diagnostic.trim().replaceAll(args.at(-2), '[redacted]');
        reject(Error(reason || 'Bridge exited before connecting (' + (signal || 'exit code ' + code) + ').'));
      });
      child.once('message', message => message.ready ? resolve() : reject(Error(message.error)));
    });
    console.log('Bridge connected. Background process ID ' + child.pid + '. Stop this process to end the bridge.');
    child.disconnect();
    child.stderr.destroy();
    child.unref();
  } catch (error) {
    child.kill();
    throw error;
  } finally { clearTimeout(timer); }
}

async function main() {
  if (Number(process.versions.node.split('.')[0]) < 22 || typeof fetch !== 'function') {
    throw new Error('SiteNote requires Node.js 22 or newer. Install it and retry.');
  }
  await init();
  // The downloaded bridge runs as a script or through the existing node -e launcher.
  const scriptMode = process.argv[1] === __filename;
  const [mode, ...args] = process.argv.slice(scriptMode ? 2 : 1);
  if (mode === '--background') return startBackground(args, scriptMode);
  if (mode === '--check') return checkBridge(args);
  const background = process.env.SITENOTE_BACKGROUND_START === '1' && !!process.send;
  const takesPath = mode === '--file' || mode === '--dir';
  const hosted = takesPath || mode === '--pick';
  const [target, key, backend] = takesPath ? args : [undefined, ...args];
  const validPort = portNumber(mode);
  if ((!hosted && !validPort) || (takesPath && !target) || !key || !backend) {
    throw new Error('Copy a new bridge command from the review notebook.');
  }
  const origin = notebookOrigin(backend);
  const source = hosted ? await selectSource(mode, target) : null;
  let session = await fetch(new URL('/api/dev/bridge', origin), {
    headers: { Authorization: 'Bearer ' + key }, redirect: 'error', signal: AbortSignal.timeout(10000)
  });
  if (session.status === 404) {
    await session.body?.cancel();
    session = await fetch(new URL('/api/session/' + encodeURIComponent(key), origin), { redirect: 'error', signal: AbortSignal.timeout(10000) });
  }
  if (session.status === 429) {
    const retryAfter = session.headers.get('Retry-After');
    await session.body?.cancel();
    const wait = /^\d{1,5}$/.test(retryAfter || '') ? retryAfter + ' seconds' : 'a minute';
    throw new Error('The review is receiving too many requests. Retry this same bridge command in ' + wait + '.');
  }
  if (!session.ok) throw new Error('Could not open the review session (HTTP ' + session.status + '). Copy a fresh bridge command from the developer review.');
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
  const hmr = validPort && process.env.SITENOTE_BRIDGE_HMR === '1';
  let socket, retry, retryDelay = 2000;
  let closing = false;

  function rebase(value, prefix) {
    if (typeof value !== 'string') return value;
    if (value === prefix || value.startsWith(prefix + '/') || value.startsWith(prefix + '?') || value.startsWith(prefix + '#')) {
      return value;
    }
    return /^(?:\/|http:\/\/)/i.test(value.trim())
      ? localPreviewPath(value, local, local, prefix) ?? value : value;
  }
  function rewriteCss(css, prefix) {
    return css.replace(/(url\(\s*['"]?|@import\s+['"])((?:\/|https?:\/\/)[^\s'")]+)/gi,
      (_, start, value) => start + rebase(value, prefix));
  }
  function rewriteImportMap(source, prefix) {
    try {
      const map = JSON.parse(source);
      if (!map || typeof map !== 'object') return source;
      if (map.imports && typeof map.imports === 'object') {
        for (const [key, value] of Object.entries(map.imports)) map.imports[key] = rebase(value, prefix);
      }
      if (map.scopes && typeof map.scopes === 'object') {
        const nextScopes = {};
        for (const [scope, entries] of Object.entries(map.scopes)) {
          const nextEntries = entries && typeof entries === 'object' ? { ...entries } : entries;
          if (nextEntries && typeof nextEntries === 'object') {
            for (const [key, value] of Object.entries(nextEntries)) nextEntries[key] = rebase(value, prefix);
          }
          nextScopes[rebase(scope, prefix)] = nextEntries;
        }
        map.scopes = nextScopes;
      }
      return JSON.stringify(map);
    } catch { return source; }
  }
  function rewriteModules(source, prefix) {
    let imports;
    try { imports = parse(source)[0]; } catch { return source; }
    for (const item of imports.reverse()) {
      const value = rebase(item.specifier, prefix);
      if (value === item.specifier) continue;
      const quoted = item.type === 'dynamic';
      const replacement = JSON.stringify(value).replace(/</g, '\\u003c');
      source = source.slice(0, item.start) + (quoted ? replacement : replacement.slice(1, -1).replace(/'/g, '\\u0027')) +
        source.slice(item.end);
    }
    return rewriteRouterReads(source, prefix);
  }
  function authorizeCspPolicy(policy, helperUrl, nonce) {
    return policy.split(',').map(entry => {
      const directives = entry.split(';').map(part => part.trim());
      for (const directive of ['script-src-elem', 'script-src', 'default-src']) {
        const index = directives.findIndex(part => part.split(/\s/, 1)[0].toLowerCase() === directive);
        if (index < 0) continue;
        const sources = directives[index].split(/\s+/).slice(1);
        const strict = sources.includes("'strict-dynamic'");
        if (!strict && sources.includes("'self'")) break;
        const updated = [directive === 'default-src' ? 'script-src' : directive,
          ...sources.filter(source => source !== "'none'"), strict ? "'nonce-" + nonce + "'" : helperUrl].join(' ');
        if (directive === 'default-src') directives.push(updated);
        else directives[index] = updated;
        break;
      }
      return directives.join('; ');
    }).join(', ');
  }
  function authorizePreviewHook(headers, helperUrl) {
    const nonce = randomBytes(16).toString('base64');
    for (const name of ['content-security-policy', 'content-security-policy-report-only']) {
      if (headers[name]) headers[name] = authorizeCspPolicy(headers[name], helperUrl, nonce);
    }
    return nonce;
  }
  function rewriteHtml(html, prefix, headers, documentUrl) {
    const anchorNamespace = prefix.endsWith('/' + previewId) ? '' : '?anchor=' + previewId;
    const helperPath = prefix + '/__sitenote/preview-hook.js';
    const helperUrl = new URL(helperPath, origin).href;
    const nonce = authorizePreviewHook(headers, helperUrl);
    const helper = '<script src="' + helperPath + anchorNamespace + '" nonce="' + nonce + '"></script>';
    let hasHead = false;
    const tags = /<\/picture\s*>|<!--[\s\S]*?-->|<(script|style)\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/\1\s*>|<([a-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
    let base = documentUrl;
    if (/<base\b/i.test(html)) for (const match of html.matchAll(tags)) {
      if (match[4]?.toLowerCase() !== 'base') continue;
      const href = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(match[5]);
      if (!href) continue;
      base = navigationUrl(href[1] ?? href[2] ?? href[3], documentUrl) ?? documentUrl;
      break;
    }
    const browserBase = new URL(localPreviewPath(base.href, documentUrl, local, prefix) ?? base.href, origin);
    function documentReference(value, from = base) {
      if (!value || /^[#?]/.test(value) || value === prefix || value.startsWith(prefix + '/')) return value;
      return localPreviewPath(value, from, local, prefix) ?? value;
    }
    function imagePolicy(attributes) {
      const candidates = [];
      let explicit = false;
      for (const [, key, dbl, single, bare] of attributes.matchAll(/\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
        const value = dbl ?? single ?? bare ?? '';
        switch (key.toLowerCase()) {
          case 'crossorigin': explicit = true; break;
          case 'src': candidates.push(value); break;
          case 'srcset': candidates.push(...value.split(',').map(item => item.trim().split(/\s/)[0])); break;
        }
      }
      const local = candidates.every(value => {
        try {
          const target = new URL(documentReference(value), browserBase);
          return target.origin === origin.origin && target.pathname.startsWith(prefix + '/');
        } catch { return false; }
      });
      return { explicit, local, hasSource: candidates.length > 0 };
    }

    // The img controls request mode for the entire picture. Collect even
    // later source tags before emitting the fallback, ignoring raw script text.
    const externalPictures = new Set();
    let picture;
    if (/<picture\b/i.test(html)) {
      for (const match of html.matchAll(tags)) {
        const tag = match[4]?.toLowerCase();
        if (tag === 'picture') picture = match.index;
        else if (/^<\/picture/i.test(match[0])) picture = undefined;
        else if (tag === 'source' && picture !== undefined && !imagePolicy(match[5]).local) {
          externalPictures.add(picture);
        }
      }
    }
    picture = undefined;
    function rewriteAttrs(attributes, tagName = '') {
      let updated = attributes.replace(/(\s(?:src|href|xlink:href|action|formaction|poster|data|srcset|style)\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/gi,
        (all, name, quoted) => {
          const quote = /^[\x22\x27]/.test(quoted) ? quoted[0] : '';
          const value = quote ? quoted.slice(1, -1) : quoted;
          if (/^\s*style\b/i.test(name)) return name + quote + rewriteCss(value, prefix) + quote;
          const next = /^\s*srcset\b/i.test(name)
            ? value.replace(/(^|,\s*)((?:\/|https?:\/\/)[^\s,]+)/gi, (_, start, url) => start + documentReference(url))
            : documentReference(value, tagName === 'base' ? documentUrl : base);
          if (next === value) return all;
          const safe = quote === "'" ? next.replace(/'/g, '%27') : next.replace(/"/g, '%22');
          return name + (quote || '"') + safe + (quote || '"');
        });
      if (tagName === 'img' && !externalPictures.has(picture)) {
        const policy = imagePolicy(updated);
        if (!policy.explicit && policy.hasSource && policy.local) updated = ' crossorigin="anonymous"' + updated;
      }
      if (tagName === 'meta' && /\bhttp-equiv\s*=\s*(?:"refresh"|'refresh'|refresh)/i.test(updated)) {
        updated = updated.replace(/(\bcontent\s*=\s*)(["']?)(\d+\s*;\s*url\s*=\s*)([^"'\s>]+)(\2)/i,
          (_, attr, q, lead, url, qEnd) => attr + q + lead + documentReference(url) + qEnd);
      } else if (tagName === 'meta' && /\bhttp-equiv\s*=\s*(?:"content-security-policy"|'content-security-policy'|content-security-policy)/i.test(updated)) {
        updated = updated.replace(/(\bcontent\s*=\s*)(?:"([^"]*)"|'([^']*)')/i,
          (_, attr, dbl, sgl) => {
            const q = dbl !== undefined ? '"' : "'";
            return attr + q + authorizeCspPolicy(dbl ?? sgl, helperUrl, nonce) + q;
          });
      }
      return updated;
    }
    html = html.replace(tags, (tag, raw, rawAttrs, content, name, attrs, offset) => {
      if (raw) {
        if (raw.toLowerCase() === 'style') content = rewriteCss(content, prefix);
        else if (raw.toLowerCase() === 'script' && /\btype\s*=\s*(?:"importmap"|'importmap'|importmap)/i.test(rawAttrs)) {
          content = rewriteImportMap(content, prefix);
        } else if (/^\s*\(?self\.__next_f\b/.test(content)) {
          // Next.js encodes startup chunks and preloads as escaped strings in its hydration data.
          content = content.replace(/(\\")\/_next\/static\//g, '$1' + prefix + '/_next/static/');
        } else content = rewriteModules(content, prefix);
        return '<' + raw + rewriteAttrs(rawAttrs, raw.toLowerCase()) + '>' + content + '</' + raw + '>';
      }
      const tagName = name?.toLowerCase();
      if (tagName === 'picture') picture = offset;
      else if (/^<\/picture/i.test(tag)) picture = undefined;
      if (!hasHead && tagName === 'head') {
        hasHead = true;
        return tag + helper;
      }
      return name ? '<' + name + rewriteAttrs(attrs, tagName) + '>' : tag;
    });
    if (hasHead) return html;
    // A page with an implicit head can still execute scripts during parsing.
    return html.replace(/^(?:\s|<!--[\s\S]*?-->|<!doctype\b[^>]*>|<html\b[^>]*>)*/i, '$&' + helper);
  }

  async function fetchLocal(url, options) {
    try { return await fetch(url, options); }
    catch (error) {
      if (hosted || error.cause?.code !== 'ECONNREFUSED') throw error;
      const ipv6 = new URL(url);
      ipv6.hostname = '[::1]';
      return fetch(ipv6, options);
    }
  }
  if (background) {
    try {
      const response = await fetchLocal(local, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(5000) });
      await response.body?.cancel();
    } catch {
      closeServer();
      throw Error('Could not reach the local HTTP app on port ' + port + '. Start the app on that port or correct the port and retry.');
    }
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
    const response = await fetchLocal(url, options);
    const headers = Object.fromEntries(response.headers);
    const cookies = response.headers.getSetCookie();
    delete headers['set-cookie'];
    delete headers['x-frame-options'];
    for (const name of ['content-security-policy', 'content-security-policy-report-only']) {
      if (headers[name]) {
        headers[name] = stripFrameAncestors(headers[name]);
      }
    }
    if (response.status >= 300 && response.status < 400 && headers.location) {
      const target = localPreviewPath(headers.location, url, local, prefix);
      if (!target) {
        await response.body?.cancel();
        return { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8' },
          body: Buffer.from('This preview redirected outside its configured local site.').toString('base64') };
      }
      headers.location = target;
    }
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
      body = Buffer.from(rewriteHtml(body.toString('utf8'), prefix, headers, url));
      headers['content-type'] = 'text/html; charset=utf-8';
    } else if (response.status !== 206 && /^text\/css\b/i.test(headers['content-type'] || '')) {
      body = Buffer.from(rewriteCss(body.toString('utf8'), prefix));
    } else if (response.status !== 206 && (
      /^(?:text|application)\/(?:x-)?(?:java|ecma)script\b/i.test(headers['content-type'] || '') ||
      (response.ok && /\.(?:m?js|cjs)$/i.test(url.pathname) &&
        /^(?:application\/octet-stream|text\/plain|$)/i.test(headers['content-type'] || ''))
    )) {
      headers['content-type'] = 'application/javascript; charset=utf-8';
      let source = rewriteModules(body.toString('utf8'), prefix);
      if (url.pathname.endsWith('/@vite/client') && /\bconst wsToken\s*=/.test(source)) {
        // Vite assembles update imports and CSS refresh URLs at run time.
        // Static import rewriting cannot see them; keep the emitted base scoped.
        source = source.replace(/^(\s*const base[ \t]*=[ \t]*)("(?:\\.|[^"\\])*")([ \t]*(?:\|\|[ \t]*"\/")?[ \t]*;)/m,
          (line, declaration, literal, suffix) => {
            try {
              const scoped = localPreviewPath(JSON.parse(literal) || '/', local, local, prefix);
              return scoped ? declaration + JSON.stringify(scoped) + suffix : line;
            } catch { return line; }
          });
      }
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
    return { status: response.status, headers, cookies, body: body.toString('base64') };
  }

  function connect() {
    let rejected = false;
    let readyAt;
    const requests = new Map();
    const channels = new Map();
    const connection = socket = new WebSocket(endpoint, {
      headers: { Authorization: 'Bearer ' + key }, handshakeTimeout: 10000, maxPayload: maxBuffered
    });
    function send(message) {
      if (connection.readyState !== WebSocket.OPEN) return false;
      if (connection.bufferedAmount > maxBuffered) {
        connection.terminate();
        return false;
      }
      connection.send(JSON.stringify(message), error => { if (error) connection.terminate(); });
      return true;
    }
    function closeChannel(id, notify) {
      const channel = channels.get(id);
      if (!channel) return;
      channels.delete(id);
      if (channel.readyState !== WebSocket.CLOSED) channel.terminate();
      if (notify) send({ type: 'hmr-close', id });
    }
    function multiplex({ type, id, path, protocol, data }) {
      if (typeof id !== 'string' || !streamId.test(id)) return;
      if (type === 'hmr-open') {
        if (channels.has(id)) return;
        const route = hmr && hmrTarget(path, protocol);
        if (!route || channels.size >= hmrMaxChannels) return send({ type: 'hmr-close', id });
        const target = new URL(route, local);
        if (target.origin !== local.origin) return send({ type: 'hmr-close', id });
        target.protocol = 'ws:';
        function dial(address, ipv4) {
          let dev;
          try {
            dev = new WebSocket(address, protocol || [], { handshakeTimeout: 4000, maxPayload: hmrMaxFrame,
              followRedirects: false, perMessageDeflate: false });
          } catch {
            return channels.has(id) ? closeChannel(id, true) : send({ type: 'hmr-close', id });
          }
          let opened = false;
          channels.set(id, dev);
          const drop = () => { if (channels.get(id) === dev) closeChannel(id, true); };
          dev.on('error', error => {
            if (channels.get(id) === dev && ipv4 && !opened && error.code === 'ECONNREFUSED') {
              const ipv6 = new URL(address);
              ipv6.hostname = '[::1]';
              dial(ipv6, false);
            } else drop();
          });
          dev.on('close', drop);
          dev.on('open', () => {
            if (channels.get(id) !== dev) return;
            opened = true;
            if (!send({ type: 'hmr-opened', id, ...(dev.protocol ? { protocol: dev.protocol } : {}) })) drop();
          });
          dev.on('message', (bytes, binary) => {
            if (channels.get(id) !== dev) return;
            if (binary || bytes.length > hmrMaxFrame || connection.bufferedAmount > hmrMaxFrame * hmrMaxChannels) return drop();
            if (!send({ type: 'hmr-data', id, data: bytes.toString('utf8') })) drop();
          });
        }
        dial(target, true);
      } else if (type === 'hmr-data') {
        const channel = channels.get(id);
        if (!channel) return;
        if (channel.readyState !== WebSocket.OPEN || typeof data !== 'string' ||
            Buffer.byteLength(data) > hmrMaxFrame || channel.bufferedAmount > hmrMaxFrame * 2) return closeChannel(id, true);
        channel.send(data, error => { if (error && channels.get(id) === channel) closeChannel(id, true); });
      } else if (type === 'hmr-close') closeChannel(id, false);
    }
    connection.on('message', async (raw, binary) => {
      let message;
      try {
        if (binary) throw Error();
        message = JSON.parse(raw);
        if (!message || typeof message.type !== 'string') throw Error();
      } catch { connection.close(1003, 'Invalid relay message'); return; }
      if (message.type === 'ready') {
        if (readyAt !== undefined) return;
        readyAt = Date.now();
        if (hmr) send({ type: 'bridge-capabilities', hmr: true });
        if (background && process.connected) process.send({ ready: true });
        console.log('Preview connected. Keep this terminal open during the review.');
        return;
      }
      if (readyAt === undefined) return;
      if (['hmr-open', 'hmr-data', 'hmr-close'].includes(message.type)) {
        multiplex(message);
        return;
      }
      if (message.type === 'cancel') {
        requests.get(message.id)?.abort();
        return;
      }
      if (message.type !== 'request' || typeof message.id !== 'string' || !streamId.test(message.id) || requests.has(message.id)) return;
      const controller = new AbortController();
      requests.set(message.id, controller);
      let reply;
      try {
        reply = await forward(message, controller.signal);
      } catch (error) {
        const text = error.cause?.code === 'ECONNREFUSED'
          ? 'No local website responded on port ' + port + '.' : 'Local preview failed: ' + error.message;
        reply = { status: 502, upstreamError: true, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: Buffer.from(text).toString('base64') };
      }
      // Concurrent module loads can fill the socket faster than the developer's
      // uplink drains. Keep the reply cancellable until there is room to send.
      while (!controller.signal.aborted && connection.readyState === WebSocket.OPEN &&
             connection.bufferedAmount > maxBuffered) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      requests.delete(message.id);
      if (!controller.signal.aborted) send({ id: message.id, ...reply });
    });
    let alive = true;
    connection.on('pong', () => { alive = true; });
    const heartbeat = setInterval(() => {
      if (connection.readyState !== WebSocket.OPEN) return;
      if (!alive) return connection.terminate();
      alive = false;
      connection.ping();
    }, 15000).unref();
    connection.on('error', error => {
      if (closing) return;
      rejected = /Unexpected server response: (401|403|404|410)(?:\b|$)/.test(error.message);
      if (background && process.connected) process.send({ error: 'Relay connection failed: ' + error.message + '. Check the notebook address and WebSocket access.' });
      console.error('Bridge connection failed: ' + error.message);
    });
    connection.on('close', (code, reason) => {
      clearInterval(heartbeat);
      for (const request of requests.values()) request.abort();
      requests.clear();
      for (const id of channels.keys()) closeChannel(id, false);
      if (!closing && code !== 1000 && code !== 4012 && !rejected) {
        if (readyAt && Date.now() - readyAt >= 30000) retryDelay = 2000;
        console.error('Bridge disconnected. Retrying in ' + retryDelay / 1000 + ' seconds.');
        retry = setTimeout(connect, retryDelay);
        retryDelay = Math.min(30000, retryDelay * 2);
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
  if (process.send && !background) process.once('disconnect', close);
  connect();
}

main().catch(error => {
  if (process.env.SITENOTE_BACKGROUND_START === '1' && process.connected) process.send({ error: error.message });
  console.error('Bridge failed: ' + error.message);
  process.exitCode = 1;
});
