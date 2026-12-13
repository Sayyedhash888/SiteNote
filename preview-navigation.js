const loopbackHosts = new Set(['127.0.0.1', '[::1]', 'localhost']);
const invalidReference = /[\u0000-\u001f\u007f\\]/;

function navigationUrl(value, base) {
  if (typeof value !== 'string' || !value || invalidReference.test(value)) return null;
  try {
    const url = new URL(value, base);
    return url.username || url.password ? null : url;
  } catch { return null; }
}

const withPath = url => url.pathname + url.search + url.hash;
const inPreview = (path, prefix) => path === prefix || path.startsWith(prefix + '/');

function localPreviewPath(value, base, local, prefix) {
  const target = navigationUrl(value, base);
  if (!target || target.protocol !== 'http:' || !loopbackHosts.has(target.hostname) || target.port !== local.port) return null;
  return (inPreview(target.pathname, prefix) ? '' : prefix) + withPath(target);
}

// A relay response may navigate only within the same scoped preview, even if
// the local bridge is an older client that sent a relative Location verbatim.
function scopedPreviewLocation(value, request, prefix) {
  const destination = navigationUrl(value, request);
  if (!destination || destination.origin !== request.origin) return null;
  const reference = value.trim();
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|\/preview(?:[/?#]|$))/i.test(reference)) {
    return inPreview(destination.pathname, prefix) ? withPath(destination) : null;
  }
  if (reference.startsWith('/') && /^\/preview(?:\/|$)/.test(destination.pathname)) return null;
  // An older bridge may send relative Location unchanged. Interpret it
  // against the upstream path, not the notebook URL's capability segments.
  const upstream = new URL('http://127.0.0.1/');
  upstream.pathname = request.pathname.slice(prefix.length);
  upstream.search = request.search;
  return localPreviewPath(value, upstream, upstream, prefix);
}

function stripFrameAncestors(value) {
  return value.split(',').map(policy =>
    policy.split(';').filter(part => !/^\s*frame-ancestors(?:\s|$)/i.test(part)).join(';').trim()
  ).filter(Boolean).join(', ');
}

module.exports = { navigationUrl, localPreviewPath, scopedPreviewLocation, stripFrameAncestors };
