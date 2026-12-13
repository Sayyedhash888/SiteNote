import { errorPayload } from '../api-error.js';
import { ReviewError } from '../review-model.js';
import { sameOriginOrAbsent } from './room-capability.mjs';
export { roomToken, roomIdFromToken } from './room-capability.mjs';

export const privateHeaders = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff'
};
export const operationId = /^[\w-]{16,80}$/;
export const livePath = '/live';
export const previewRequestLimit = 4 * 1024 * 1024;
export const previewSizeError = 'The preview request exceeds 4 MiB.';
export const bearer = request => /^Bearer ([\w-]+)$/i.exec(request.headers.get('Authorization') || '')?.[1];
export const json = (body, status = 200, headers) =>
  Response.json(body, { status, headers: { ...privateHeaders, ...headers } });
export const reply = (body, status = 200, headers) =>
  new Response(body, { status, headers: { ...privateHeaders, ...headers } });

export const apiError = (status, message, details, headers) => json(errorPayload(status, message, details), status, headers);

export function failure(error, headers) {
  if (error instanceof ReviewError) return apiError(error.status, error.message, error, headers);
  console.error('SiteNote request failed', error.code || error.name);
  return apiError(500, 'SiteNote could not complete this request. Try again.', undefined, headers);
}

export function requireSameHost(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return;
  let host;
  try { host = new URL(origin).host; } catch {}
  if (!host || host !== new URL(request.url).host) throw new ReviewError(403, 'Open the notebook directly to make changes.');
}

export function requireSameOrigin(request) {
  if (!sameOriginOrAbsent(request)) throw new ReviewError(403, 'Open the notebook directly to make changes.');
}

export async function readBytes(request, limit, message) {
  const encoding = request.headers.get('Content-Encoding');
  if (encoding && encoding !== 'identity') throw new ReviewError(415, 'This request encoding is unsupported.');
  if (Number(request.headers.get('Content-Length')) > limit) throw new ReviewError(413, message);
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        throw new ReviewError(413, message);
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
}

export async function readJson(request) {
  const bytes = await readBytes(request, 1200 * 1024, 'The attachment or drawing is too large.');
  let body;
  try { body = JSON.parse(bytes.toString()); } catch {}
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ReviewError(400, 'Send a valid JSON request.');
  return body;
}

export function widgetHeaders(request) {
  const origin = request.headers.get('Origin');
  return origin?.startsWith('https://') ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : undefined;
}
