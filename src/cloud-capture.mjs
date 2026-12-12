// @ts-check
import { publicUrl } from '../review-input.js';
import { apiError, json, readBytes, readJson } from './worker-http.js';

function allows(source, origin) {
  if (source === '*' || source === origin.protocol) return true;
  const match = /^(?:(https?):\/\/)?(\*\.|\*)?([\w.-]*)(?::(\d+|\*))?\/?$/i.exec(source);
  if (!match) return false;
  const [, scheme = 'https', wildcard, host, port] = match;
  if (scheme.toLowerCase() + ':' !== origin.protocol) return false;
  if (port !== '*' && (port || (scheme === 'https' ? '443' : '80')) !==
      (origin.port || (origin.protocol === 'https:' ? '443' : '80'))) return false;
  return wildcard === '*' || (wildcard ? origin.hostname.endsWith('.' + host.toLowerCase())
    : origin.hostname === host.toLowerCase());
}

export function blocked(headers, origin) {
  if (/(?:^|,)\s*(deny|sameorigin)\s*(?:,|$)/i.test(headers.get('x-frame-options') || '')) return true;
  return (headers.get('content-security-policy') || '').split(',').some(policy => {
    const rule = policy.split(';').map(s => s.trim()).find(s => /^frame-ancestors(?:\s|$)/i.test(s));
    // The public target is always cross-origin, so 'self' cannot match.
    return rule !== undefined && !rule.split(/\s+/).slice(1).some(s => allows(s, origin));
  });
}

async function probe(target, origin) {
  const signal = AbortSignal.timeout(3000);
  for (let hop = 0; hop < 4; hop++) {
    const send = method => fetch(target, { method, redirect: 'manual', signal });
    let response = await send('HEAD');
    if (!response.ok && response.status >= 400) {
      await response.body?.cancel();
      response = await send('GET');
    }
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) return blocked(response.headers, origin);
    target = validate(new URL(location, target).href, origin);
  }
  return false;
}

function validate(value, origin) {
  const url = new URL(publicUrl(value, origin.host));
  url.hostname = url.hostname.replace(/\.$/, '');
  if (url.hostname === origin.hostname || url.port) throw Error('Invalid public host');
  return url;
}

/** @param {Request} request @param {CloudCaptureEnv} env */
export async function captureRequest(request, env, registry, mode) {
  if (!env.BROWSER_WORKER_URL || !env.BROWSER_WORKER_TOKEN) return apiError(503, 'Cloud Render is unavailable.');
  const body = await readJson(request);
  const origin = new URL(request.url);
  let url;
  try { url = validate(body.url, origin); }
  catch { return apiError(400, 'Use a public HTTPS website on port 443.'); }
  if (mode) {
    if (await registry.cloudMode(url.hostname, body.remember === true)) {
      return json({ mode: 'cloud_browser' });
    }
    if (await probe(url, origin).catch(() => false)) {
      await registry.cloudMode(url.hostname, true);
      return json({ mode: 'cloud_browser' });
    }
    return json({ mode: 'iframe' });
  }

  const { width = 1280, height = 720, noCache = false } = body;
  if (![width, height].every(n => Number.isInteger(n) && n >= 240 && n <= 2560) || typeof noCache !== 'boolean') {
    return apiError(400, 'Invalid capture dimensions or cache option.');
  }
  try {
    const endpoint = new URL('/capture', env.BROWSER_WORKER_URL);
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) throw Error();
    const response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { Authorization: 'Bearer ' + env.BROWSER_WORKER_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: url.href, width, height, fullPage: true, waitMs: 500, noCache })
    });
    if (!response.ok) { await response.body?.cancel(); throw Error(); }
    const bytes = await readBytes(response, 16 * 1024 * 1024, 'Capture too large.');
    const data = JSON.parse(bytes.toString());
    if (data?.ok !== true || typeof data.screenshotBase64 !== 'string' || !data.screenshotBase64 ||
        ![data.pageSize?.width, data.pageSize?.height].every(n => Number.isInteger(n) && n > 0 && n <= 100000) ||
        data.pageSize.width * data.pageSize.height > 80000000) throw Error();
    // Reject unexpected landing URLs before returning or caching the snapshot.
    // The browser service must independently enforce network policy before connecting.
    if (data.finalUrl !== undefined) validate(data.finalUrl, origin);
    // Do not forward debug fields, response headers or echoed credentials.
    const { ok, cacheHit, workerId, title, finalUrl, viewport, pageSize, quality, errorTriage,
      screenshotBase64, elements, consoleErrors, failedRequests } = data;
    if ([elements, consoleErrors, failedRequests].some(list => list != null && !Array.isArray(list))) throw Error();
    return json({ ok, cacheHit, workerId, title, finalUrl, viewport, pageSize, quality, errorTriage,
      screenshotBase64, elements, consoleErrors, failedRequests });
  } catch {
    return apiError(502, 'Cloud Render could not capture this page. Retry or open the site separately.');
  }
}
