// @ts-check
import { publicUrl } from '../review-input.js';
import { apiError, json, readBytes, readJson } from './worker-http.js';

// Allow time for the renderer's 25-second navigation budget, settling,
// taking the screenshot and returning it. The browser request allows 50s.
const captureSettleMs = 3000;
const captureRequestMs = 45000;
export const hasCloudConsent = request => request.headers.get('X-SiteNote-Cloud-Consent') === '1';
export const cloudConsentRequired = () => apiError(403, 'Allow Cloud Render in this review before sending its Live URL.',
  { code: 'CLOUD_CONSENT_REQUIRED', hint: 'Choose Allow Cloud Render in SiteNote, or use local capture.' });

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
export async function captureRequest(request, env, registry, mode, guestBody = undefined) {
  if (!hasCloudConsent(request)) return cloudConsentRequired();
  if (!env.BROWSER_WORKER_URL || !env.BROWSER_WORKER_TOKEN) return apiError(503, 'Cloud Render is unavailable.');
  const body = guestBody ?? await readJson(request);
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
  const viewportOnly = !!guestBody || body.viewportOnly === true;
  let stage = 'connect';
  try {
    const endpoint = new URL('/capture', env.BROWSER_WORKER_URL);
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) throw Error();
    const response = await fetch(endpoint, {
      // workerd rejects redirect: 'error'. Never forward the service token to a redirect.
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(captureRequestMs),
      headers: { Authorization: 'Bearer ' + env.BROWSER_WORKER_TOKEN, 'Accept-Encoding': 'identity', 'Content-Type': 'application/json' },
      // Note evidence should not reuse a cached frame from a previous review.
      body: JSON.stringify({ url: url.href, width, height, fullPage: !viewportOnly,
        waitMs: captureSettleMs, noCache: viewportOnly || noCache })
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status >= 300 && response.status < 400) return apiError(502, 'Cloud browser endpoint redirected.');
      return apiError(502, 'Cloud browser returned HTTP ' + response.status + '.');
    }
    stage = 'read';
    const bytes = await readBytes(response, 16 * 1024 * 1024, 'Capture too large.');
    stage = 'decode';
    const data = JSON.parse(bytes.toString());
    if (data?.ok !== true || typeof data.screenshotBase64 !== 'string' || !data.screenshotBase64 ||
        ![data.pageSize?.width, data.pageSize?.height].every(n => Number.isInteger(n) && n > 0 && n <= 100000) ||
        data.pageSize.width * data.pageSize.height > 80000000) throw Error();
    // Reject unexpected landing URLs before returning or caching the snapshot.
    // The browser service must independently enforce network policy before connecting.
    if (guestBody || data.finalUrl !== undefined) {
      let landing;
      try { landing = validate(data.finalUrl, origin); }
      catch { return apiError(502, 'Cloud browser returned a missing or invalid landing URL.'); }
      if (guestBody && landing.href !== url.href) return apiError(403, 'Cloud redirect left the room’s allowed URL.');
    }
    if (viewportOnly) {
      if (data.quality?.usable === false) return apiError(502, 'Cloud browser reported an unusable page.');
      return json({ screenshotBase64: data.screenshotBase64 });
    }
    // Do not forward debug fields, response headers or echoed credentials.
    const { ok, cacheHit, workerId, title, finalUrl, viewport, pageSize, quality, errorTriage,
      screenshotBase64, elements, consoleErrors, failedRequests } = data;
    if ([elements, consoleErrors, failedRequests].some(list => list != null && !Array.isArray(list))) throw Error();
    return json({ ok, cacheHit, workerId, title, finalUrl, viewport, pageSize, quality, errorTriage,
      screenshotBase64, elements, consoleErrors, failedRequests });
  } catch (error) {
    console.error('Cloud Render', stage, error.name, String(error.message).replace(/https?:\/\/\S+|[\w-]{20,}/gi, '[redacted]').slice(0, 160));
    return apiError(502, error.name === 'TimeoutError' ? `Cloud browser timed out after ${captureRequestMs / 1000} seconds.` :
      error instanceof SyntaxError ? 'Cloud browser returned invalid JSON.' :
      error instanceof TypeError ? 'Could not connect to the cloud browser.' : 'Invalid cloud browser response.');
  }
}
