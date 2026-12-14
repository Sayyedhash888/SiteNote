import { apiError } from './worker-http.js';

const policies = {
  create: 'ROOM_CREATE_LIMITER',
  createAccount: 'ACCOUNT_ROOM_CREATE_LIMITER',
  write: 'PUBLIC_WRITE_LIMITER',
  probe: 'AUTH_PROBE_LIMITER',
  capture: 'CLOUD_CAPTURE_LIMITER',
  proxy: 'PREVIEW_PROXY_LIMITER'
};

function clientKey(request) {
  // Cloudflare supplies this header at ingress. Never use X-Forwarded-For,
  // a path parameter, a raw credential or another client-controlled value.
  const address = request.headers.get('CF-Connecting-IP');
  if (!address || !/^[0-9a-f:.]{1,45}$/i.test(address)) return null;
  if (!address.includes(':') && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(address)) return null;
  try {
    const normalized = new URL(address.includes(':') ? `http://[${address}]/` : `http://${address}/`).hostname;
    return normalized ? 'ip:' + normalized : null;
  } catch { return null; }
}

// Native bindings are intentionally approximate and location-local. The guest
// capture endpoint also has its existing stricter, durable room-wide limit.
export async function enforceRateLimit(request, env, policy, { key, headers } = {}) {
  const name = policies[policy];
  if (!name || !Object.hasOwn(policies, policy)) throw new TypeError('Unknown rate-limit policy.');
  const bucket = key ? 'principal:' + key : clientKey(request);
  // Plain local requests do not have Cloudflare ingress identity. They must not
  // all consume one shared fallback bucket. Hosted ingress provides the header.
  if (!bucket) return null;
  const unavailable = () => apiError(503, 'Request limiting is temporarily unavailable.', undefined, headers);
  try {
    const success = (await env[name]?.limit({ key: bucket }))?.success;
    if (success === true) return null;
    if (success !== false) return unavailable();
  } catch {
    return unavailable();
  }
  const responseHeaders = new Headers(headers);
  if (responseHeaders.has('Access-Control-Allow-Origin')) {
    responseHeaders.append('Access-Control-Expose-Headers', 'Retry-After');
  }
  // The native API does not return a reset timestamp. Advertise its full window.
  responseHeaders.set('Retry-After', '60');
  return apiError(429, 'Too many requests. Try again in a minute.',
    { code: 'RATE_LIMITED', hint: 'Wait for the Retry-After interval before retrying.' }, Object.fromEntries(responseHeaders));
}
