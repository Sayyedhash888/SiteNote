import { createHash, randomBytes } from 'node:crypto';
import bridge from './bundles/bridge.bundle.txt';
import widget from './bundles/widget.bundle.txt';
import { mcpCredential } from '../review-developer.js';
import { ReviewError } from '../review-model.js';
import { creationInput } from '../review-input.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerNotebookTools } from '../notebook-mcp-tools.js';
import { mcpHttp } from './mcp-http.js';
import { version } from '../package.json';
import { accountHash, agentKeyPattern, devHash, developerRegistry, notebookFields } from './developer-registry.js';
import { agentHeader, authConfig, clerkCsp, clerkUser, legacyCreateHeader, requireUser, userHeader } from './auth.js';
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
  const config = authConfig(env, url);
  const key = bearer(request) || '';
  const agentMatch = agentKeyPattern.exec(key);
  const agentHash = agentMatch && Buffer.from(agentMatch[1], 'base64url').toString('hex');
  const registry = hash => developerRegistry(env, hash);
  const internal = (user, agent, socket = false) => {
    const headers = new Headers(request.headers);
    for (const header of [userHeader, agentHeader, legacyCreateHeader]) headers.delete(header);
    const reviewKey = headers.get('X-SiteNote-Review');
    headers.delete('X-SiteNote-Review');
    if (user) {
      headers.set(userHeader, user);
      headers.delete('Authorization');
      if (roomToken.test(reviewKey || '')) headers.set('Authorization', 'Bearer ' + reviewKey);
    }
    if (agent) headers.set(agentHeader, agent);
    if (socket) {
      headers.delete('Sec-WebSocket-Protocol');
      if (user) headers.set('Sec-WebSocket-Protocol', 'sitenote');
    }
    return headers;
  };
  const forward = (name, user, agent, socket) => {
    url.pathname = path;
    return room(name).fetch(new Request(new Request(url, request), { headers: internal(user, agent, socket) }));
  };
  if (path === '/api/auth/config' && request.method === 'GET') return json(config);
  const notebook = /^\/api\/notebooks\/([a-f0-9]{32})\/(assets|share-link|feedback|launcher|canvas)(?:\/|$)/.exec(path);
  if (notebook) {
    const user = await clerkUser(request, env, config);
    const preflight = notebook[2] === 'assets' && request.method === 'OPTIONS' && widgetHeaders(request);
    let agent;
    if (agentHash && (notebook[2] === 'feedback' ||
        (notebook[2] === 'assets' && ['GET', 'HEAD'].includes(request.method)) ||
        (notebook[2] === 'share-link' && request.method === 'GET'))) {
      const result = await registry(agentHash).fetch('https://notebook.internal/_agent', {
        headers: { Authorization: 'Bearer ' + key }
      });
      if (result.ok) agent = agentHash;
    }
    if (!user && !agent && !preflight && !devKeyPattern.test(key) && !(roomToken.test(key) && key.startsWith(notebook[1]))) return notFound();
    return forward(notebook[1], user, agent);
  }
  if (path === '/api/notebooks' || path.startsWith('/api/notebooks/') ||
      ['/api/dev/active-notebook', '/api/dev/mcp-heartbeat', '/api/dev/agent-key'].includes(path)) {
    const user = await clerkUser(request, env, config);
    const legacy = devKeyPattern.test(key);
    const agentRegistry = agentHash && ['/api/dev/mcp-heartbeat', '/api/notebooks', '/api/notebooks/open-or-create'].includes(path);
    if (!user && !legacy && !agentRegistry) {
      if (config.mode === 'local') return json({ error: 'Use your SiteNote developer key.' }, 401);
      requireUser(user, config);
    }
    const headers = internal(user);
    if (config.mode === 'local') headers.set(legacyCreateHeader, 'true');
    url.pathname = path;
    const hash = user ? accountHash(user) : agentRegistry ? agentHash : devHash(key);
    return registry(hash).fetch(new Request(new Request(url, request), { headers }));
  }

  if (path === '/mcp') {
    const origin = request.headers.get('Origin');
    if (origin !== null && origin !== url.origin) return json({ error: 'Origin is not allowed.' }, 403);
    if (agentHash || (config.mode === 'local' && devKeyPattern.test(key))) {
      if (agentHash && !(await registry(agentHash).fetch('https://notebook.internal/_agent', {
        headers: { Authorization: 'Bearer ' + key }
      })).ok) return json({ error: 'Use a valid SiteNote personal API token.' }, 401, { 'WWW-Authenticate': 'Bearer' });
      const api = async (path, body) => {
        const headers = { Authorization: 'Bearer ' + key };
        if (body) headers['Content-Type'] = 'application/json';
        const response = await fetchWorker(new Request(new URL('/api' + path, url.origin), {
          method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body)
        }), env);
        const data = await response.json();
        if (!response.ok) throw Error((data.error || 'SiteNote could not complete the request.') +
          (data.note ? ' (latest version ' + data.note.version + ')' : ''));
        return data;
      };
      return mcpHttp(request, () => {
        const server = new McpServer({ name: 'sitenote-mcp', version });
        registerNotebookTools(server, api);
        return server;
      });
    }
    const reviewKey = mcpCredential(request.headers.get('Authorization'), url.searchParams.get('token'));
    if (!roomToken.test(reviewKey || '')) {
      return json({ error: 'Use the developer review credential.' }, 401, { 'WWW-Authenticate': 'Bearer' });
    }
    const headers = new Headers(request.headers);
    headers.set('Authorization', 'Bearer ' + reviewKey);
    url.pathname = '/mcp';
    url.search = '';
    return room(reviewKey.slice(0, 32)).fetch(new Request(new Request(url, request), { headers }));
  }

  if (path === '/api/sessions' && request.method === 'POST') {
    requireSameHost(request);
    const user = await clerkUser(request, env, config);
    const body = await readJson(request);
    const temporary = !user && config.mode !== 'local' && body.temporary === true;
    if (!temporary && config.mode !== 'local') requireUser(user, config);
    if (body.operationId !== undefined && (typeof body.operationId !== 'string' || !operationId.test(body.operationId))) {
      throw new ReviewError(400, 'A valid request ID is required.');
    }
    if (user) {
      const input = creationInput(body, url.host);
      url.pathname = '/api/notebooks/open-or-create';
      const headers = internal(user);
      headers.set('Idempotency-Key', input.operationId || crypto.randomUUID());
      const result = await registry(accountHash(user)).fetch(new Request(url, { method: 'POST', headers,
        body: JSON.stringify({ ...notebookFields(input), start_fresh: true }) }));
      if (!result.ok) return result;
      const { owner, guest } = await result.json();
      return json({ owner, guest });
    }
    const name = body.operationId
      ? createHash('sha256').update((temporary ? 'temporary:' : 'create:') + body.operationId).digest('hex').slice(0, 32)
      : randomBytes(16).toString('hex');
    url.pathname = (temporary ? '/_temporary/' : '/_create/') + name;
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
    const user = await clerkUser(request, env, config);
    return user || (roomToken.test(key) && key.startsWith(snapshot[1])) ? forward(snapshot[1], user) : notFound();
  }

  if (path.startsWith('/api/dev/')) {
    const key = bearer(request) || '';
    return roomToken.test(key) ? forward(key.slice(0, 32)) : json({ error: 'Use the developer review credential.' }, 403);
  }
  const review = /^\/api\/session\/([^/]+)(?:\/|$)/.exec(path);
  if (review) return roomToken.test(review[1]) ? forward(review[1].slice(0, 32), await clerkUser(request, env, config)) : notFound();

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
    return roomToken.test(key) ? forward(key.slice(0, 32), await clerkUser(request, env, config, true), undefined, true) : reply(null, 401);
  }
  if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket' ||
      /^\/(api|preview|relay|_create|_temporary)(\/|$)/.test(path)) return notFound();

  if (request.method === 'GET' || request.method === 'HEAD') {
    if (path === '/bridge.js') return reply(request.method === 'HEAD' ? null : bridge, 200, javascript);
    if (path === '/sitenote-widget.js') return reply(request.method === 'HEAD' ? null : widget, 200, javascript);
  }

  const reviewPage = /^\/(?:workspace\/?|legacy\/?|(?:owner|r)\/[^/]+\/?)$/.test(path);
  url.pathname = reviewPage ? '/' : path;
  const asset = await env.ASSETS.fetch(new Request(url, request));
  if (asset.status === 404 && !reviewPage && ['GET', 'HEAD'].includes(request.method) &&
      !/^\/(?:api|preview|relay|live|__sitenote_notebook|__scopeshield_notebook)(?:\/|$)/.test(path) &&
      (request.headers.get('Accept') || '').includes('text/html')) {
    url.pathname = '/404.html';
    const page404 = await env.ASSETS.fetch(new Request(url, request));
    return new Response(request.method === 'HEAD' ? null : page404.body, { status: 404, headers: page404.headers });
  }
  const clerkPage = config.mode === 'clerk' && ['/', '/index.html'].includes(url.pathname) && !path.startsWith('/r/');
  if (!reviewPage && !clerkPage) return asset;
  const headers = new Headers(asset.headers);
  for (const [name, value] of Object.entries(privateHeaders)) headers.set(name, value);
  if (clerkPage) headers.set('Content-Security-Policy', clerkCsp(config.frontend));
  return new Response(asset.body, { status: asset.status, headers });
}

export default {
  async fetch(request, env) {
    try { return await fetchWorker(request, env); }
    catch (error) { return failure(error); }
  }
};
