import { createHash, randomBytes } from 'node:crypto';
import bridge from './bundles/bridge.bundle.txt';
import widget from './bundles/widget.bundle.txt';
import { mcpCredential } from '../review-developer.js';
import { ReviewError } from '../review-model.js';
import { devHash, developerRegistry } from './developer-registry.js';
import { devKeyPattern } from '../public/notebook-normalize.mjs';
import { bearer, failure, json, livePath, operationId, previewRequestLimit, previewSizeError, privateHeaders, readJson, reply, requireSameHost, roomToken, widgetHeaders } from './worker-http.js';
export { ReviewRoomDO } from './review-room.js';
export { DeveloperRegistryDO } from './developer-registry.js';

const notFound = () => json({ error: 'This review link is invalid or is no longer available.' }, 404);
const javascript = { 'Content-Type': 'text/javascript; charset=utf-8' };

async function fetchWorker(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/__(?:sitenote|scopeshield)_notebook(?=\/)/, '');
  const room = name => env.REVIEW_ROOM.get(env.REVIEW_ROOM.idFromName(name));
  const forward = name => {
    url.pathname = path;
    return room(name).fetch(new Request(url, request));
  };
  const notebook = /^\/api\/notebooks\/([a-f0-9]{32})\/(assets|share-link|feedback|launcher|canvas)(?:\/|$)/.exec(path);
  if (notebook) {
    const key = bearer(request) || '';
    const preflight = notebook[2] === 'assets' && request.method === 'OPTIONS' && widgetHeaders(request);
    if (!preflight && !devKeyPattern.test(key) && !(roomToken.test(key) && key.startsWith(notebook[1]))) return notFound();
    return forward(notebook[1]);
  }
  if (path === '/api/notebooks' || path.startsWith('/api/notebooks/') ||
      ['/api/dev/active-notebook', '/api/dev/mcp-heartbeat'].includes(path)) {
    const key = bearer(request) || '';
    if (!devKeyPattern.test(key)) return json({ error: 'Use your SiteNote developer key.' }, 401);
    url.pathname = path;
    return developerRegistry(env, devHash(key)).fetch(new Request(url, request));
  }

  if (path === '/mcp') {
    const origin = request.headers.get('Origin');
    if (origin !== null && origin !== url.origin) return json({ error: 'Origin is not allowed.' }, 403);
    const key = mcpCredential(request.headers.get('Authorization'), url.searchParams.get('token'));
    if (!roomToken.test(key || '')) {
      return json({ error: 'Use the developer review credential.' }, 401, { 'WWW-Authenticate': 'Bearer' });
    }
    const headers = new Headers(request.headers);
    headers.set('Authorization', 'Bearer ' + key);
    url.pathname = '/mcp';
    url.search = '';
    return room(key.slice(0, 32)).fetch(new Request(new Request(url, request), { headers }));
  }

  if (path === '/api/sessions' && request.method === 'POST') {
    requireSameHost(request);
    const body = await readJson(request);
    if (body.operationId !== undefined && (typeof body.operationId !== 'string' || !operationId.test(body.operationId))) {
      throw new ReviewError(400, 'A valid request ID is required.');
    }
    const name = body.operationId
      ? createHash('sha256').update('create:' + body.operationId).digest('hex').slice(0, 32)
      : randomBytes(16).toString('hex');
    url.pathname = '/_create/' + name;
    return room(name).fetch(new Request(url, { method: 'POST', body: JSON.stringify(body) }));
  }

  const widgetRoute = /^\/api\/widget\/([a-f0-9]{32})\/notes$/.exec(path);
  if (widgetRoute) {
    const headers = widgetHeaders(request);
    if (!headers) return reply(null, 403);
    if (request.method === 'OPTIONS') {
      return reply(null, 204, { ...headers, 'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Review-Session',
        'Access-Control-Allow-Methods': 'GET, POST' });
    }
    const key = bearer(request) || '';
    return roomToken.test(key) ? forward(key.slice(0, 32)) :
      json({ error: 'Use the current widget invitation on the configured staging site.' }, 403, headers);
  }

  const snapshot = /^\/api\/rooms\/([a-f0-9]{32})\/snapshots\/[\w-]+$/.exec(path);
  if (snapshot) {
    const key = bearer(request) || '';
    return roomToken.test(key) && key.startsWith(snapshot[1]) ? forward(snapshot[1]) : notFound();
  }

  if (path.startsWith('/api/dev/')) {
    const key = bearer(request) || '';
    return roomToken.test(key) ? forward(key.slice(0, 32)) : json({ error: 'Use the developer review credential.' }, 403);
  }
  const review = /^\/api\/session\/([^/]+)(?:\/|$)/.exec(path);
  if (review) return roomToken.test(review[1]) ? forward(review[1].slice(0, 32)) : notFound();

  const preview = /^\/(preview|relay)\/([^/]+)(?:\/|$)/.exec(path);
  if (preview && roomToken.test(preview[2])) {
    if (preview[1] === 'preview' && Number(request.headers.get('Content-Length')) > previewRequestLimit) {
      await request.body?.cancel();
      return reply(previewSizeError, 413);
    }
    return forward(preview[2].slice(0, 32));
  }

  if (path === livePath) {
    const key = url.searchParams.get('key') || '';
    return roomToken.test(key) ? forward(key.slice(0, 32)) : reply(null, 401);
  }
  if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket' ||
      /^\/(api|preview|relay|_create)(\/|$)/.test(path)) return notFound();

  if (request.method === 'GET' || request.method === 'HEAD') {
    if (path === '/bridge.js') return reply(request.method === 'HEAD' ? null : bridge, 200, javascript);
    if (path === '/sitenote-widget.js') return reply(request.method === 'HEAD' ? null : widget, 200, javascript);
  }

  const reviewPage = /^\/(owner|r)\/[^/]+\/?$/.test(path);
  url.pathname = reviewPage ? '/' : path;
  const asset = await env.ASSETS.fetch(new Request(url, request));
  if (!reviewPage) return asset;
  const headers = new Headers(asset.headers);
  for (const [name, value] of Object.entries(privateHeaders)) headers.set(name, value);
  return new Response(asset.body, { status: asset.status, headers });
}

export default {
  async fetch(request, env) {
    try { return await fetchWorker(request, env); }
    catch (error) { return failure(error); }
  }
};
