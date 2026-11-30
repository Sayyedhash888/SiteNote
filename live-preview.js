const { createHash } = require('node:crypto');
const { init, parse } = require('es-module-lexer/js');

const maxResponse = 16 * 1024 * 1024;
const redirects = [301, 302, 303, 307, 308];
const escapeAttribute = value => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function rewriteCss(css, rebase) {
  return css.replace(/(url\(\s*['"]?|@import\s+['"])([^\s'")]+)/gi,
    (_, start, value) => start + rebase(value));
}

async function rewriteModules(source, rebase) {
  await init();
  let imports;
  try { imports = parse(source)[0]; } catch { return source; }
  for (const item of imports.reverse()) {
    if (!item.specifier || item.glob) continue;
    const value = rebase(item.specifier);
    if (value === item.specifier) continue;
    const dynamic = item.type === 'dynamic';
    source = source.slice(0, item.start) + (dynamic ? JSON.stringify(value) : value) + source.slice(item.end);
  }
  return source;
}

async function rewriteHtml(html, rebase, injected) {
  const tags = /<!--[\s\S]*?-->|<(script|style)\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/\1\s*>|<([a-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
  function attrs(attributes) {
    return attributes.replace(/(\s(?:src|href|action|formaction|poster|data|srcset|style)\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/gi,
      (_, name, quoted) => {
        const quote = /^['"]/.test(quoted) ? quoted[0] : '';
        const value = quote ? quoted.slice(1, -1) : quoted;
        const next = /^\s*style\b/i.test(name) ? rewriteCss(value, rebase) :
          /^\s*srcset\b/i.test(name) ? value.replace(/(^|,\s*)((?:https?:)?\/\/[^\s,]+|\/(?!\/)[^\s,]+)/g,
            (_, start, url) => start + rebase(url)) : rebase(value);
        return name + quote + next + quote;
      });
  }
  const chunks = [];
  let end = 0, inserted = false;
  for (const match of html.matchAll(tags)) {
    const [tag, raw, rawAttrs, content, name, attributes] = match;
    const start = match.index;
    chunks.push(html.slice(end, start));
    end = start + tag.length;
    if (raw) {
      const source = raw.toLowerCase() === 'style' ? rewriteCss(content, rebase) :
        /\btype\s*=\s*(['"]?)module\1(?:\s|$)/i.test(rawAttrs) ? await rewriteModules(content, rebase) : content;
      chunks.push('<' + raw + attrs(rawAttrs) + '>' + source + '</' + raw + '>');
    } else if (name) {
      if (name.toLowerCase() === 'base') continue;
      chunks.push('<' + name + attrs(attributes) + '>');
      if (!inserted && name.toLowerCase() === 'head') {
        chunks.push(injected);
        inserted = true;
      }
    } else chunks.push(tag);
  }
  chunks.push(html.slice(end));
  const output = chunks.join('');
  return inserted ? output : output.replace(/^\s*(?:<!doctype[^>]*>)?/i, start => start + injected);
}

async function livePreview({ session, origin, prefix, path, query, method, header, signal, fetchUpstream }) {
  const headers = {
    'Content-Security-Policy': "sandbox allow-scripts allow-forms; frame-ancestors 'self'; base-uri " + origin
  };
  const send = (body, status) => ({ body: method === 'HEAD' ? null : body, status, headers });
  if (!['GET', 'HEAD'].includes(method)) return send(null, 405);
  const destination = header('Sec-Fetch-Dest');
  const document = destination === 'iframe' || destination === 'document';
  const upstream = new URL(session.url);
  if (upstream.protocol !== 'https:' || upstream.username || upstream.password || upstream.port ||
      upstream.host.replace(/\.$/, '') === new URL(origin).host.replace(/\.$/, '')) return send(null, 400);
  upstream.pathname = path;
  upstream.search = query;
  upstream.hash = '';
  const anchor = createHash('sha256').update('preview-anchor:' + session.owner).digest('hex').slice(0, 32);
  const hook = '<script src="' + escapeAttribute(origin + prefix + '/__sitenote/preview-hook.js?anchor=' + anchor) +
    '" data-sitenote-origin="' + escapeAttribute(origin) + '"></script>';
  function upstreamError(status) {
    if (!document) return send(null, status);
    delete headers['Content-Disposition'];
    delete headers['Content-Range'];
    headers['Content-Type'] = 'text/html; charset=utf-8';
    return send('<!doctype html><html lang="en" data-preview-error="live"><head><meta charset="utf-8">' +
      '<title>Preview unavailable</title>' + hook + '</head><body>Preview unavailable.</body></html>', status);
  }
  function rebase(value) {
    if (!/^(?:https?:)?\//i.test(value)) return value;
    try {
      const url = new URL(value, upstream);
      if (url.origin === upstream.origin) return origin + prefix + url.pathname + url.search + url.hash;
    } catch {}
    return value;
  }

  const requestHeaders = Object.fromEntries(['Accept', 'Accept-Language', 'Range', 'If-Range', 'User-Agent']
    .map(name => [name, header(name)]).filter(([, value]) => value));
  let response;
  try {
    response = await fetchUpstream(upstream, { method, headers: requestHeaders, signal });
  } catch {
    return upstreamError(502);
  }
  const { status, body, headers: source } = response;
  if ([403, 502, 503].includes(status)) {
    await body?.cancel().catch(() => {});
    return upstreamError(status);
  }
  if (redirects.includes(status) && source.get('Location')) {
    await body?.cancel().catch(() => {});
    let next;
    try { next = new URL(source.get('Location'), upstream); } catch { return send(null, 422); }
    if (next.origin !== upstream.origin) return send('The preview redirected to a different site.', 422);
    headers.Location = rebase(next.href);
    return send(null, status);
  }
  for (const name of ['Content-Type', 'Content-Language', 'Content-Range', 'Accept-Ranges', 'Content-Disposition']) {
    const value = source.get(name);
    if (value) headers[name] = value;
  }
  // Keep upstream framing restrictions scoped to the original site.
  const framedBy = source.get('Content-Security-Policy')?.split(',').flatMap(policy =>
    policy.split(';').map(part => part.trim()).filter(part => /^frame-ancestors(?:\s|$)/i.test(part))) || [];
  if (!framedBy.length) {
    const framing = source.get('X-Frame-Options')?.trim().toUpperCase();
    if (framing === 'DENY') framedBy.push("frame-ancestors 'none'");
    if (framing === 'SAMEORIGIN') framedBy.push('frame-ancestors ' + upstream.origin);
  }
  for (const policy of framedBy) headers['Content-Security-Policy'] += ', ' + policy.replace(/'self'/gi, upstream.origin);
  if (!body) return send(null, status);
  if (method === 'HEAD' || [204, 205, 304].includes(status)) {
    await body.cancel();
    return send(null, status);
  }

  if (Number(source.get('Content-Length')) > maxResponse) {
    await body.cancel();
    return send(null, 413);
  }
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of body) {
      size += chunk.byteLength;
      if (size > maxResponse) return send(null, 413);
      chunks.push(chunk);
    }
  } catch {
    return upstreamError(502);
  }
  let data = Buffer.concat(chunks, size);
  const type = headers['Content-Type'] || '';
  if (status !== 206 && /^text\/html\b/i.test(type)) {
    const base = '<base href="' + escapeAttribute(rebase(upstream.href)) + '">';
    data = Buffer.from(await rewriteHtml(data.toString('utf8'), rebase, base + hook));
    headers['Content-Type'] = 'text/html; charset=utf-8';
  } else if (status !== 206 && /^text\/css\b/i.test(type)) {
    data = Buffer.from(rewriteCss(data.toString('utf8'), rebase));
  } else if (status !== 206 && /^(?:text|application)\/(?:x-)?javascript\b/i.test(type)) {
    data = Buffer.from(await rewriteModules(data.toString('utf8'), rebase));
  }
  return data.length > maxResponse ? send(null, 413) : send(data, status);
}

module.exports = { livePreview };
