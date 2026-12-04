const cookieName = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const cookieValue = /^(?:[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*|"[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*")$/;
const namespace = access => '__Secure-sitenote-preview.' + access + '.';

function readPreviewCookies(header, access) {
  const scope = namespace(access);
  const cookies = (header || '').split(';').map(part => part.trim()).flatMap(part => {
    if (!part.startsWith(scope)) return [];
    const cookie = part.slice(scope.length);
    const equal = cookie.indexOf('=');
    return equal > 0 && cookieName.test(cookie.slice(0, equal)) && cookieValue.test(cookie.slice(equal + 1))
      ? [cookie] : [];
  });
  return [...new Set(cookies)].join('; ');
}

function scopePreviewCookies(response, access, requestPath) {
  // Older bridge bundles still include a single Set-Cookie in the header map.
  const cookies = Array.isArray(response.cookies) ? response.cookies : [response.headers?.['set-cookie']];
  const scoped = [];
  let totalLength = 0;
  for (const raw of cookies.slice(0, 32)) {
    if (typeof raw !== 'string' || raw.length > 4096 || /[\r\n]/.test(raw)) continue;
    const [pair, ...parts] = raw.split(';').map(part => part.trim());
    const equal = pair.indexOf('=');
    if (equal <= 0 || !cookieName.test(pair.slice(0, equal)) || !cookieValue.test(pair.slice(equal + 1))) continue;
    let path = '';
    const lifetime = [];
    for (const part of parts) {
      if (/^Path=\/(?![\/\\])/i.test(part)) {
        try { path = new URL(part.slice(5), 'https://preview.invalid').pathname; } catch {}
      } else if (/^Max-Age=-?\d+$/i.test(part) || (/^Expires=/i.test(part) && Number.isFinite(Date.parse(part.slice(8))))) {
        lifetime.push(part);
      }
    }
    if (!path) {
      const pathname = requestPath.split('?')[0];
      path = pathname.slice(0, pathname.lastIndexOf('/')) || '/';
    }
    const cookie = [namespace(access) + pair, 'Path=/preview/' + access + path,
      'Secure', 'HttpOnly', 'SameSite=None', ...lifetime].join('; ');
    const partitioned = cookie + '; Partitioned';
    if (partitioned.length > 4096 || totalLength + cookie.length + partitioned.length > 8192) continue;
    // Some browsers use different cookie partitions for sandboxed navigations and fetch requests.
    scoped.push(cookie, partitioned);
    totalLength += cookie.length + partitioned.length;
  }
  return scoped;
}

module.exports = { readPreviewCookies, scopePreviewCookies };
