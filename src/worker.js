import { createHash, randomBytes } from 'node:crypto';
import bridge from './bundles/bridge.bundle.txt';
import widget from './bundles/widget.bundle.txt';
import { preloaderCsp, preloaderHashes } from '../preloader-csp.cjs';
import { ReviewError } from '../review-model.js';
import { captureRequest } from './cloud-capture.mjs';
import { creationInput } from '../review-input.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { NOTEBOOK_MCP_INSTRUCTIONS, registerNotebookTools } from '../notebook-mcp-tools.js';
import { mcpHttp } from './mcp-http.js';
import { enforceRateLimit } from './rate-limit.js';
import { notebookLinks } from '../notebook-serializer.mjs';
import { version } from '../package.json';
import { workspaceDemo } from '../public/demo-books.mjs';
import { developerRegistry, notebookFields } from './developer-registry.js';
import { accountRequired, agentHeader, authConfig, clerkCsp, clerkUser, legacyCreateHeader, mcpCredential, ownerRequired, requireUser, resolveAuth, scopeHeader, userHeader } from './auth.js';
import { apiError, failure, json, livePath, operationId, previewRequestLimit, previewSizeError, privateHeaders, readJson, reply, requireSameOrigin, roomIdFromToken, roomToken, widgetHeaders } from './worker-http.js';
export { ReviewRoomDO } from './review-room.js';
export { DeveloperRegistryDO } from './developer-registry.js';

const notFound = () => apiError(404, 'This review link is invalid or is no longer available.');
const javascript = { 'Content-Type': 'text/javascript; charset=utf-8' };
const assetSuffix = /\.(?:[cm]?js|css|map|wasm|json|webmanifest|xml|txt|csv|pdf|zip|gz|br|woff2?|ttf|otf|eot|ico|svgz?|png|apng|jpe?g|gif|webp|avif|bmp|tiff?|mp[34]|webm|ogg|wav|m4[av]|mov|vtt|glb|gltf)\/*$/i;

function acceptsMissingPage(request, pathname) {
  const dest = request.headers.get('Sec-Fetch-Dest');
  if (dest && !['document', 'iframe', 'frame', 'empty'].includes(dest)) return false;
  if (!request.headers.get('Accept')?.toLowerCase().includes('text/html')) return false;
  // Decode once for classification only. Never rewrite the routing or asset lookup path.
  try { return !assetSuffix.test(decodeURIComponent(pathname)); }
  catch { return false; }
}
const workerPath = url => url.pathname.replace(/^\/__(?:sitenote|scopeshield)_notebook(?=\/)/, '');

async function fetchMcp(request, env, url) {
  const origin = request.headers.get('Origin');
  const external = origin !== null && origin !== url.origin;
  // Trust exact configured origins, not all origins. Browser calls from an
  // allowed external origin must send a token rather than use a Clerk cookie.
  const allowed = (env.MCP_ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
  if (external && !allowed.includes(origin)) return apiError(403, 'Origin is not allowed.',
    { hint: 'Connect from the SiteNote origin, a configured MCP client origin, or a native MCP client.' }, { Vary: 'Origin' });
  const cors = {
    ...(origin === null ? {} : { 'Access-Control-Allow-Origin': origin }),
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, X-API-Key, Content-Type, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id, MCP-Protocol-Version, WWW-Authenticate, Retry-After',
    Vary: 'Origin'
  };
  if (request.method === 'OPTIONS') return reply(null, 204, cors);

  const headers = new Headers(request.headers);
  const credential = mcpCredential(request, url);
  if (credential !== null) headers.set('Authorization', credential);
  headers.delete('X-API-Key');
  if (external) headers.delete('Cookie');
  url.searchParams.delete('token');
  let response;
  try {
    response = await fetchWorker(new Request(new Request(url, request), { headers }), env);
  } catch (error) {
    response = failure(error);
  }
  // MCP tooling can issue several protocol requests per successful tool call.
  // Count failed credential probes, not ordinary traffic in an agent session.
  if (response.status === 401) {
    const limited = await enforceRateLimit(request, env, 'probe');
    if (limited) {
      await response.body?.cancel();
      response = limited;
    }
  }
  const responseHeaders = new Headers(response.headers);
  for (const [name, value] of Object.entries(cors)) {
    if (name === 'Vary') responseHeaders.append(name, value);
    else responseHeaders.set(name, value);
  }
  if (response.status === 401) responseHeaders.set('WWW-Authenticate', 'Bearer');
  return new Response(response.body, { status: response.status, headers: responseHeaders });
}

async function fetchWorker(request, env) {
  const url = new URL(request.url);
  const path = workerPath(url);
  const room = name => env.REVIEW_ROOM.get(env.REVIEW_ROOM.idFromName(name));
  const config = authConfig(env, url);
  const registry = hash => developerRegistry(env, hash);
  // This static capability response does not verify credentials or touch a DO.
  if (path === '/api/auth/config' && request.method === 'GET') return json(env.BROWSER_WORKER_URL && env.BROWSER_WORKER_TOKEN
    ? { ...config, cloudCapture: true } : config);
  const review = /^\/api\/session\/([^/]+)(?:\/|$)/.exec(path);
  const pathCredential = review?.[1];
  const reviewId = roomIdFromToken(pathCredential);
  const widgetRoute = /^\/api\/widget\/([a-f0-9]{32})\/notes$/.exec(path);
  const guestCapture = /^\/api\/rooms\/([a-f0-9]{32})\/capture$/.exec(path);
  const probe = path === livePath || (path === '/api/dev/agent-key' && request.method === 'POST') || (request.method === 'GET' &&
    (/^\/api\/session\/[^/]+\/?$/.test(path) || widgetRoute ||
      /^\/api\/notebooks\/[a-f0-9]{32}\/(?:links|share-link)$/.test(path) ||
      ['/api/dev/bridge', '/api/dev/bridge/health'].includes(path)));
  const publicWrite = (request.method === 'POST' || request.method === 'DELETE') &&
    (/^\/api\/session\/[^/]+\/notes(?:\/|$)/.test(path) || widgetRoute);
  if (probe || publicWrite) {
    const limited = await enforceRateLimit(request, env, publicWrite ? 'write' : 'probe',
      { headers: widgetRoute ? widgetHeaders(request) : undefined });
    if (limited) return limited;
  }
  if (review && !reviewId) return notFound();
  // Validate the public Origin before the DO transport normalizes the URL.
  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method) &&
      /^\/api\/(?:session\/|notebooks(?:\/|$)|dev\/)/.test(path) &&
      !/^\/api\/notebooks\/[a-f0-9]{32}\/assets(?:\/|$)/.test(path)) requireSameOrigin(request);
  const auth = /^\/(?:api(?:\/|$)|mcp$)/.test(path) ? await resolveAuth(request, env, config, {
    pathCredential,
    async lookupAgent(hash, token) {
      const response = await registry(hash).fetch('https://notebook.internal/_agent', {
        headers: { Authorization: 'Bearer ' + token }
      });
      if (response.ok) return response.json();
      await response.body?.cancel();
    }
  }) : null;
  if ((request.method === 'POST' && ['/api/sessions', '/api/notebooks', '/api/notebooks/open-or-create'].includes(path)) ||
      (request.method === 'POST' && (guestCapture || ['/api/capture', '/api/capture/mode'].includes(path)))) {
    const key = auth.accountId && (auth.actorType === 'session' || auth.actorType === 'agent_token') ? auth.accountId : undefined;
    const policy = ['/api/sessions', '/api/notebooks', '/api/notebooks/open-or-create'].includes(path) ?
      (key ? 'createAccount' : 'create') : 'capture';
    const limited = await enforceRateLimit(request, env, policy, { key });
    if (limited) return limited;
  }
  if (path === '/api/capture' || path === '/api/capture/mode') {
    if (request.method !== 'POST') return apiError(405, 'Use POST.');
    requireSameOrigin(request);
    requireUser(auth.actorType === 'session' && auth.accountId, config);
    if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return apiError(415, 'Send a JSON capture request.');
    }
    return captureRequest(request, env, registry(auth.registryHash), path.endsWith('/mode'));
  }
  const internal = (context, socket = false) => {
    const headers = new Headers(request.headers);
    for (const header of [userHeader, agentHeader, scopeHeader, legacyCreateHeader]) headers.delete(header);
    const reviewKey = headers.get('X-SiteNote-Review');
    headers.delete('X-SiteNote-Review');
    // Only the preview relay can consume cookies, and it passes only cookies
    // whose names are scoped to this exact preview capability.
    if (!path.startsWith('/preview/')) headers.delete('Cookie');
    if (context?.accountId && context.actorType === 'session') {
      headers.set(userHeader, context.accountId);
      headers.delete('Authorization');
      if (roomToken.test(reviewKey || '')) headers.set('Authorization', 'Bearer ' + reviewKey);
    }
    if (context?.actorType === 'owner_key') headers.set('Authorization', 'Bearer ' + context.key);
    if (context?.registryHash && context.actorType !== 'session') headers.set(agentHeader, context.registryHash);
    if (context?.scopedNotebookId) headers.set(scopeHeader, context.scopedNotebookId);
    if (socket) {
      headers.delete('Sec-WebSocket-Protocol');
      if (context?.accountId) headers.set('Sec-WebSocket-Protocol', 'sitenote');
    }
    return headers;
  };
  const forward = (name, context = auth, socket = false) => {
    url.pathname = path;
    return room(name).fetch(new Request(new Request(url, request), { headers: internal(context, socket) }));
  };
  const registryRequest = (target = path, context = auth) => {
    const headers = internal(context);
    if (context.accountId) headers.set(userHeader, context.accountId);
    headers.set(agentHeader, context.registryHash);
    if (config.mode === 'local') headers.set(legacyCreateHeader, 'true');
    const destination = new URL(url);
    destination.pathname = target;
    return registry(context.registryHash).fetch(new Request(new Request(destination, request), { headers }));
  };
  const notebookScope = options => auth.scope(async () => {
    if (!auth.registryHash) return null;
    const active = await registry(auth.registryHash).fetch('https://notebook.internal/_active', {
      headers: auth.accountId ? { [userHeader]: auth.accountId } : {}
    });
    return (await active.json()).active_notebook_id;
  }, options);

  const notebook = /^\/api\/notebooks\/([a-f0-9]{32})\/(assets|share-link|feedback|launcher|canvas)(?:\/|$)/.exec(path);
  if (notebook) {
    const [, id, resource] = notebook;
    const preflight = resource === 'assets' && request.method === 'OPTIONS' && widgetHeaders(request);
    const agentAllowed = resource === 'feedback' ||
      (resource === 'assets' && ['GET', 'HEAD'].includes(request.method)) ||
      (resource === 'share-link' && request.method === 'GET');
    if ((auth.actorType === 'agent_token' && !agentAllowed) ||
        (auth.scopedNotebookId && auth.scopedNotebookId !== id)) return notFound();
    if (!preflight && auth.actorType === 'anonymous') throw ownerRequired();
    return forward(id);
  }
  if (path === '/api/notebooks' || path.startsWith('/api/notebooks/') ||
      ['/api/dev/active-notebook', '/api/dev/mcp-heartbeat', '/api/dev/agent-key'].includes(path)) {
    const explicit = /^\/api\/notebooks\/([a-f0-9]{32})(?:\/(source|archive|links))?$/.exec(path);
    if (auth.actorType === 'owner_key') {
      if (!explicit && !(path === '/api/dev/active-notebook' && request.method === 'POST')) throw accountRequired();
      if (explicit && explicit[1] !== auth.scopedNotebookId) return notFound();
      if (request.method === 'DELETE') throw accountRequired();
      const identity = await room(auth.scopedNotebookId).fetch('https://notebook.internal/_owner', {
        headers: { Authorization: 'Bearer ' + auth.key }
      });
      if (!identity.ok) return identity;
      Object.assign(auth, await identity.json());
    }
    if (!auth.registryHash) {
      if (config.mode !== 'local') requireUser(auth.accountId, config);
      throw accountRequired();
    }
    if (auth.actorType === 'agent_token' && (
      ['/api/dev/agent-key', '/api/notebooks/import'].includes(path) || request.method === 'DELETE')) throw accountRequired();
    if (path === '/api/dev/active-notebook' && request.method === 'POST') await notebookScope({ fromBody: true });
    if (path === '/api/notebooks/active' && request.method === 'GET') {
      return registryRequest('/api/notebooks/' + await notebookScope());
    }
    if (explicit?.[2] === 'links' && request.method === 'GET') {
      const result = await registryRequest('/api/notebooks/' + explicit[1]);
      return result.ok ? json(notebookLinks(await result.json())) : result;
    }
    return registryRequest();
  }

  if (path === '/mcp') {
    if (auth.registryHash) {
      const api = async (path, body, method = body ? 'POST' : 'GET') => {
        const headers = new Headers();
        for (const header of ['Authorization', 'Cookie', 'CF-Connecting-IP']) {
          if (request.headers.has(header)) headers.set(header, request.headers.get(header));
        }
        if (body) headers.set('Content-Type', 'application/json');
        const response = await fetchWorker(new Request(new URL('/api' + path, url.origin), {
          method, headers, body: body && JSON.stringify(body)
        }), env);
        const data = await response.json();
        if (!response.ok) throw Error((data.message || data.error) + (data.hint ? ' ' + data.hint : '') +
          (data.note ? ' (latest version ' + data.note.version + ')' : ''));
        return data;
      };
      return mcpHttp(request, () => {
        const server = new McpServer({ name: 'sitenote-mcp', version }, { instructions: NOTEBOOK_MCP_INSTRUCTIONS });
        registerNotebookTools(server, api);
        return server;
      });
    }
    if (auth.actorType === 'owner_key') {
      url.search = '';
      return forward(auth.scopedNotebookId);
    }
    throw accountRequired();
  }

  if (path === '/api/sessions' && request.method === 'POST') {
    requireSameOrigin(request);
    const body = await readJson(request);
    const temporary = auth.actorType === 'anonymous' && config.mode !== 'local' && body.temporary === true;
    if (auth.actorType === 'owner_key') throw accountRequired();
    if (!temporary && config.mode !== 'local' && !auth.registryHash) requireUser(auth.accountId, config);
    if (body.operationId !== undefined && (typeof body.operationId !== 'string' || !operationId.test(body.operationId))) {
      throw new ReviewError(400, 'A valid request ID is required.');
    }
    if (auth.registryHash) {
      const input = creationInput(body, url.host);
      url.pathname = '/api/notebooks/open-or-create';
      const headers = internal(auth);
      if (auth.accountId) headers.set(userHeader, auth.accountId);
      headers.set(agentHeader, auth.registryHash);
      if (config.mode === 'local') headers.set(legacyCreateHeader, 'true');
      headers.set('Idempotency-Key', input.operationId || crypto.randomUUID());
      return registry(auth.registryHash).fetch(new Request(url, { method: 'POST', headers,
        body: JSON.stringify({ ...notebookFields(input, body.raw_source?.trim()), start_fresh: true }) }));
    }
    const name = body.operationId
      ? createHash('sha256').update((temporary ? 'temporary:' : 'create:') + body.operationId).digest('hex').slice(0, 32)
      : randomBytes(16).toString('hex');
    url.pathname = (temporary ? '/_temporary/' : '/_create/') + name;
    return room(name).fetch(new Request(url, { method: 'POST', body: JSON.stringify(body) }));
  }

  if (widgetRoute) {
    const headers = widgetHeaders(request);
    if (!headers) return apiError(403, 'Use the current widget invitation on the configured staging site.');
    if (request.method === 'OPTIONS') {
      return reply(null, 204, { ...headers, 'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Review-Session',
        'Access-Control-Allow-Methods': 'GET, POST' });
    }
    return auth.actorType === 'owner_key' ? forward(auth.scopedNotebookId) :
      apiError(403, 'Use the current widget invitation on the configured staging site.', undefined, headers);
  }

  if (guestCapture) {
    if (request.method !== 'POST') return apiError(405, 'Use POST.');
    requireSameOrigin(request);
    // Both room token types have the same format. Only the room can
    // distinguish an active guest link from an owner or revoked link.
    if (auth.actorType !== 'owner_key' || auth.scopedNotebookId !== guestCapture[1]) return notFound();
    if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') {
      return apiError(415, 'Send a JSON capture request.');
    }
    return forward(guestCapture[1]);
  }

  const snapshot = /^\/api\/rooms\/([a-f0-9]{32})\/snapshots\/[\w-]+$/.exec(path);
  if (snapshot) {
    if (auth.actorType === 'anonymous' || (auth.scopedNotebookId && auth.scopedNotebookId !== snapshot[1])) return notFound();
    return forward(snapshot[1]);
  }

  if (path.startsWith('/api/dev/')) {
    if (!auth.registryHash && auth.actorType !== 'owner_key') throw ownerRequired();
    if (auth.actorType === 'agent_token' && !['/api/dev/review', '/api/dev/bridge'].includes(path)) {
      return apiError(403, 'Use the notebook feedback tools with a personal API token.',
        { hint: 'Call get_notes or resolve_note in MCP, or use the notebook owner key for the legacy review API.' });
    }
    return forward(await notebookScope({ fromBody: ['POST', 'PATCH'].includes(request.method) }));
  }
  if (reviewId) return forward(reviewId);

  const preview = /^\/(preview|relay)\/([^/]+)(?:\/|$)/.exec(path);
  // OPTIONS can reach the upstream app too. Only the relay's opaque-origin
  // CORS preflight is answered locally.
  const previewPreflight = request.method === 'OPTIONS' && request.headers.get('Origin') === 'null' &&
    request.headers.has('Access-Control-Request-Method');
  if (preview?.[1] === 'preview' && !previewPreflight) {
    const limited = await enforceRateLimit(request, env, 'proxy', { headers: request.headers.get('Origin') === 'null' ?
      { 'Access-Control-Allow-Origin': 'null', 'Access-Control-Allow-Credentials': 'true' } : undefined });
    if (limited) return limited;
  }
  if (preview && roomToken.test(preview[2])) {
    if (preview[1] === 'preview' && Number(request.headers.get('Content-Length')) > previewRequestLimit) {
      await request.body?.cancel();
      return reply(previewSizeError, 413);
    }
    return forward(preview[2].slice(0, 32));
  }

  if (path === livePath) {
    const key = url.searchParams.get('key') || '';
    if (!roomToken.test(key)) return apiError(401, 'Use your current notebook link.');
    return forward(key.slice(0, 32), { actorType: 'session', accountId: await clerkUser(request, env, config, true) }, true);
  }
  if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket' ||
      /^\/(api|preview|relay|_create|_temporary)(\/|$)/.test(path)) return notFound();

  if (request.method === 'GET' || request.method === 'HEAD') {
    if (path === '/webp-encoder.js') {
      const encoder = await env.ASSETS.fetch(new URL('/webp-encoder.bundle.js', url));
      return reply(request.method === 'HEAD' ? null : encoder.body, encoder.status, {
        ...javascript, 'Content-Security-Policy': "default-src 'none'; script-src 'wasm-unsafe-eval'"
      });
    }
    if (path === '/bridge.js') return reply(request.method === 'HEAD' ? null : bridge, 200, javascript);
    if (path === '/sitenote-widget.js') return reply(request.method === 'HEAD' ? null : widget, 200, javascript);
  }

  const reviewPage = /^\/(?:workspace\/?|legacy\/?|(?:owner|r)\/[^/]+\/?)$/.test(path);
  const originalPath = url.pathname;
  url.pathname = workspaceDemo(url) ? '/sample-review/' : reviewPage ? '/' : path;
  const assetRequest = new Request(url, request);
  const shellPath = ['/', '/index.html'].includes(url.pathname);
  if (shellPath) {
    // A 304 from Assets carries its static policy without the inline hashes.
    assetRequest.headers.delete('If-None-Match');
    assetRequest.headers.delete('If-Modified-Since');
  }
  const asset = await env.ASSETS.fetch(assetRequest);
  if (asset.status === 404 && !reviewPage && ['GET', 'HEAD'].includes(request.method) &&
      !/^\/(?:api|preview|relay|live|__sitenote_notebook|__scopeshield_notebook)(?:\/|$)/.test(originalPath) &&
      acceptsMissingPage(request, path)) {
    // Static Assets canonicalizes /404.html to /404. Fetch the document itself,
    // without forwarding query or conditional headers from the missing URL.
    const page404 = await env.ASSETS.fetch(new Request(new URL('/404', url), { method: request.method }));
    if (page404.ok) {
      await asset.body?.cancel();
      return new Response(page404.body, { status: 404, headers: page404.headers });
    }
    await page404.body?.cancel();
  }
  const shell = asset.ok && shellPath &&
    asset.headers.get('Content-Type')?.includes('text/html');
  if (!shell) return asset;
  const clerkPage = config.mode === 'clerk' && !path.startsWith('/r/');
  const headers = new Headers(asset.headers);
  for (const [name, value] of Object.entries(privateHeaders)) headers.set(name, value);
  headers.delete('ETag');
  headers.delete('Last-Modified');
  const policy = clerkPage ? clerkCsp(config.frontend) : headers.get('Content-Security-Policy') || "default-src 'self'";
  if (request.method === 'HEAD') {
    headers.set('Content-Security-Policy', policy);
    return new Response(null, { status: asset.status, headers });
  }
  const html = await asset.text();
  headers.set('Content-Security-Policy', preloaderCsp(policy, preloaderHashes(html)));
  headers.delete('Content-Length');
  headers.delete('Content-Encoding');
  return new Response(html, { status: asset.status, headers });
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      // Route machine clients before the app shell and any browser sign-in UI.
      if (workerPath(url) === '/mcp') return await fetchMcp(request, env, url);
      return await fetchWorker(request, env);
    }
    catch (error) { return failure(error); }
  }
};
