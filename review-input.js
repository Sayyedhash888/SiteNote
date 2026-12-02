const { isIP } = require('node:net');
const { ReviewError } = require('./review-model');

function publicUrl(value, host) {
  try {
    if (typeof value !== 'string' || value.length > 2048) throw Error();
    const parsed = new URL(value.trim());
    const hostname = parsed.hostname.replace(/\.$/, '');
    const ip = isIP(hostname.replace(/^\[|\]$/g, ''));
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.host === host ||
        (!ip && (!hostname.includes('.') || /\.(?:localhost|local|internal|test|invalid|example|home\.arpa)$/.test(hostname)))) throw Error();
    if (ip === 4) {
      const [a, b, c] = hostname.split('.').map(Number);
      if ([0, 10, 127].includes(a) || a >= 224 || (a === 169 && b === 254) ||
          (a === 192 && [0, 168].includes(b)) || (a === 198 && [18, 19].includes(b)) ||
          (a === 100 && b >= 64 && b <= 127) || (a === 172 && b >= 16 && b <= 31) ||
          (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) throw Error();
    }
    if (ip === 6 && (!/^\[[23]/.test(hostname) || /^\[2001:db8(?::|\])/.test(hostname))) throw Error();
    return parsed.href;
  } catch {
    throw new ReviewError(400, 'Enter a public HTTPS preview URL without a username or password.');
  }
}

function creationInput(body, host) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 80) throw new ReviewError(400, 'Enter a project name between 1 and 80 characters.');
  const source = body.source ?? (body.url ? 'url' : 'local');
  const mode = body.mode === undefined ? 'client' : body.mode;
  if (!['client', 'solo'].includes(mode)) throw new ReviewError(400, 'Choose a notebook mode.');
  if (!['url', 'local', 'file'].includes(source)) throw new ReviewError(400, 'Choose a preview source.');
  const url = source === 'url' ? publicUrl(body.url, host) : '';
  const port = source === 'local' ? (body.port ?? 8000) : undefined;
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

module.exports = { creationInput, agentFixInput };
