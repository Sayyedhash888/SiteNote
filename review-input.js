const { isIP } = require('node:net');
const { reviewMode, reviewSource, normalizeSource } = require('./public/notebook-normalize.mjs');
const { ReviewError } = require('./review-model');

function publicUrl(value, host) {
  try {
    if (typeof value !== 'string' || value.length > 2048) throw Error();
    const parsed = new URL(value.trim());
    const hostname = parsed.hostname.replace(/\.$/, '');
    const ip = isIP(hostname.replace(/^\[|\]$/g, ''));
    const canonicalHost = value => String(value).toLowerCase().replace(/\.(?=:|$)/, '');
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || canonicalHost(parsed.host) === canonicalHost(host) ||
        (!ip && (!hostname.includes('.') || /(?:^|\.)(?:localhost|local|internal|test|invalid|example|home\.arpa)$/.test(hostname)))) throw Error();
    if (ip === 4) {
      const [a, b, c] = hostname.split('.').map(Number);
      if ([0, 10, 127].includes(a) || a >= 224 || (a === 169 && b === 254) ||
          (a === 192 && ([0, 168].includes(b) || (b === 88 && c === 99))) || (a === 198 && [18, 19].includes(b)) ||
          (a === 100 && b >= 64 && b <= 127) || (a === 172 && b >= 16 && b <= 31) ||
          (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) throw Error();
    }
    if (ip === 6) {
      const [first, second = ''] = hostname.slice(1, -1).split(':');
      const block = Number.parseInt(second || '0', 16);
      // Only global unicast; reject the same special-purpose IPv6 ranges
      // as the renderer egress policy before reaching its separate DNS check.
      if (!/^[23][a-f0-9]{3}$/.test(first) || first === '2002' ||
          (first === '2001' && (block < 0x200 || block === 0xdb8)) ||
          (first === '3fff' && block < 0x1000)) throw Error();
    }
    return parsed.href;
  } catch {
    throw new ReviewError(400, 'Enter a public HTTPS preview URL without a username or password.');
  }
}

function creationInput(body, host) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 80) throw new ReviewError(400, 'Enter a project name between 1 and 80 characters.');
  const source = reviewSource(Object.hasOwn(body, 'preview_source') ? body.preview_source :
    body.source ?? (body.url ? 'url' : 'local'));
  const mode = reviewMode(body.mode === undefined ? 'client' : body.mode);
  if (!['client', 'solo'].includes(mode)) throw new ReviewError(400, 'Choose a notebook mode.');
  if (!['url', 'local', 'file'].includes(source)) throw new ReviewError(400, 'Choose a preview source.');
  const raw = typeof body.raw_source === 'string' ? body.raw_source.trim() : body.raw_source;
  if (raw !== undefined && (typeof raw !== 'string' || raw.length > 2048)) {
    throw new ReviewError(400, 'Enter a valid preview source.');
  }
  const normal = raw && normalizeSource(source, raw);
  if (raw && !normal.normalized_source) throw new ReviewError(400, 'Enter a valid preview source.');
  const address = raw && !raw.includes('://') ? 'https://' + raw : raw;
  const url = source === 'url' ? publicUrl(address || body.url, host) : '';
  const port = source === 'local' ? (raw ? Number(normal.source_origin.split(':').at(-1)) :
    body.port === undefined ? 8000 : body.port) : undefined;
  if (source === 'local' && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new ReviewError(400, 'Enter a local port between 1 and 65535.');
  }
  return { name, source, url, port, mode, operationId: body.operationId };
}

function agentFixInput(body) {
  if (body.snapshot !== undefined || body.autoSnapshot) {
    throw new ReviewError(400, 'Save the after snapshot from the notebook browser.');
  }
  return { ...body, status: 'fixed' };
}

module.exports = { publicUrl, creationInput, agentFixInput };
