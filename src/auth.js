import { createHash } from 'node:crypto';
import { devKeyPattern, notebookIdPattern } from '../public/notebook-normalize.mjs';
import { bearer, readJson, roomIdFromToken } from './worker-http.js';
import { verifyToken } from '@clerk/backend';
import { ReviewError } from '../review-model.js';

export const userHeader = 'X-SiteNote-User';
export const agentHeader = 'X-SiteNote-Agent';
export const scopeHeader = 'X-SiteNote-Scope';
const devHash = key => createHash('sha256').update(key).digest('hex');
const accountHash = userId => devHash('clerk:' + userId);
const agentKeyPattern = /^sn_agent_([A-Za-z0-9_-]{43})_[A-Za-z0-9_-]{24}$/;
export const legacyCreateHeader = 'X-SiteNote-Legacy-Create';
const jwtPattern = /^[\w-]+\.[\w-]+\.[\w-]+$/;

export function authConfig(env, url) {
  if (env.DISABLE_AUTH === 'true' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    return { mode: 'local' };
  }
  const publishableKey = env.CLERK_PUBLISHABLE_KEY;
  const encoded = /^pk_(?:test|live)_([A-Za-z0-9+/]+={0,2})$/.exec(publishableKey || '')?.[1];
  if (encoded && (env.CLERK_SECRET_KEY || env.CLERK_JWT_KEY)) {
    try {
      const host = atob(encoded);
      if (/^(?:[a-z0-9-]+\.)+[a-z0-9-]+\$$/i.test(host)) {
        return { mode: 'clerk', publishableKey, frontend: 'https://' + host.slice(0, -1) };
      }
    } catch { /* An invalid publishable key leaves account access unavailable. */ }
  }
  return { mode: 'unconfigured' };
}

export async function clerkUser(request, env, config, socket = false) {
  const protocols = socket && request.headers.get('Sec-WebSocket-Protocol')?.split(/,\s*/);
  const token = socket ? (protocols?.[0] === 'sitenote' && protocols[1]) :
    sessionCredential(request);
  if (!token || !jwtPattern.test(token)) return;
  if (config.mode === 'clerk') {
    const origin = new URL(request.url).origin;
    try {
      const claims = await verifyToken(token, {
        secretKey: env.CLERK_SECRET_KEY, jwtKey: env.CLERK_JWT_KEY?.replace(/\\n/g, '\n'),
        authorizedParties: [origin], issuer: config.frontend
      });
      if (/^user_[A-Za-z0-9]+$/.test(claims.sub || '') && claims.azp === origin &&
          claims.iss === config.frontend && /^sess_[A-Za-z0-9]+$/.test(claims.sid || '') &&
          (!claims.sts || claims.sts === 'active')) return claims.sub;
    } catch { /* Signature and claim errors are reported without token details. */ }
  }
  throw authError(401, 'INVALID_SESSION', 'Your sign-in has expired or is invalid.', 'Sign in again and send the current session token.');
}

function sessionCredential(request) {
  const authorization = request.headers.get('Authorization');
  if (authorization !== null) return /^Bearer (\S+)$/i.exec(authorization)?.[1];
  return /(?:^|;\s*)__session=([^;]+)/.exec(request.headers.get('Cookie') || '')?.[1];
}

export function authError(status, code, message, hint) {
  return Object.assign(new ReviewError(status, message), { code, hint });
}

export const accountRequired = () => authError(401, 'ACCOUNT_TOKEN_REQUIRED', 'This operation requires account access.',
  'Sign in or send Authorization: Bearer <sn_agent_…> or <sn_dev_…>.');

export const ownerRequired = () => authError(403, 'OWNER_KEY_REQUIRED', 'The credential does not grant access to this notebook.',
  'Send the owner key in Authorization: Bearer <owner_key>, or use an account token that owns the notebook.');

export function canAccessNotebook({ accountId, registryHash, key }, notebook) {
  return (!!accountId && accountId === notebook.accountId) ||
    (!!registryHash && registryHash === notebook.registryHash) || (!!key && key === notebook.owner);
}

// Normalize credentials at the MCP boundary only. Keep an explicitly supplied
// bad credential from falling back to another header, query token, or cookie.
export function mcpCredential(request, url) {
  const authorization = request.headers.get('Authorization');
  const apiKey = request.headers.get('X-API-Key');
  const query = url.searchParams.getAll('token');
  if (authorization === null && apiKey === null && query.length > 1) return '';
  const token = authorization !== null
    ? /^Bearer\s+(.+)$/i.exec(authorization.trim())?.[1]
    : apiKey ?? (query[0] ?? null);
  if (authorization === null && token === null) return null;
  const trimmed = token?.trim() ?? '';
  return /^[\w.-]+$/.test(trimmed) ? 'Bearer ' + trimmed : '';
}

export async function resolveAuth(request, env, config, { lookupAgent, pathCredential }) {
  const authorization = request.headers.get('Authorization');
  const key = bearer(request);
  const agent = agentKeyPattern.exec(key || '');
  const roomId = roomIdFromToken(key);
  let actorType = 'anonymous', accountId = null, registryHash = null;
  if (agent) {
    registryHash = Buffer.from(agent[1], 'base64url').toString('hex');
    const identity = await lookupAgent(registryHash, key);
    if (!identity) throw authError(401, 'INVALID_AGENT_TOKEN', 'This SiteNote personal API token is invalid or has expired.',
      'Copy your current personal API token from Home Settings and send it in Authorization: Bearer <token>.');
    actorType = 'agent_token';
    accountId = identity.accountId;
  } else if (devKeyPattern.test(key || '')) {
    actorType = 'dev_key';
    registryHash = devHash(key);
  } else if (roomId) {
    if (pathCredential && key !== pathCredential) {
      throw authError(404, 'INVALID_LINK', 'This review link is invalid or is no longer available.',
        'Open your current review link or send its matching room credential.');
    }
    actorType = 'owner_key';
  } else {
    try {
      accountId = await clerkUser(request, env, config) ?? null;
    } catch (error) {
      // An ambient stale cookie must not invalidate a guest capability. The
      // room still rejects a managed owner path without valid owner access.
      if (!pathCredential || authorization !== null || error.code !== 'INVALID_SESSION') throw error;
    }
    if (accountId) {
      actorType = 'session';
      registryHash = accountHash(accountId);
    } else if (authorization !== null) {
      if (/^Bearer sn_agent_/i.test(authorization || '')) {
        throw authError(401, 'INVALID_AGENT_TOKEN', 'This SiteNote personal API token is malformed.',
          'Copy your current personal API token from Home Settings and send it in Authorization: Bearer <token>.');
      }
      throw authError(401, 'INVALID_CREDENTIAL', 'This SiteNote credential is invalid.',
        'Send Authorization: Bearer <personal API token, developer key, or notebook owner key>.');
    }
  }
  const url = new URL(request.url);
  const context = {
    actorType, accountId, registryHash, key,
    scopedNotebookId: roomId,
    canAccessNotebook: notebook => canAccessNotebook(context, notebook),
    async scope(activeNotebookId, { fromBody = false } = {}) {
      let requested = url.searchParams.get('notebook_id') ?? undefined;
      if (requested === undefined && fromBody && request.body) {
        requested = (await readJson(request.clone())).notebook_id;
      }
      if (requested !== undefined && (typeof requested !== 'string' || !notebookIdPattern.test(requested))) {
        throw authError(400, 'INVALID_NOTEBOOK_ID', 'The notebook ID is invalid.', 'Use a notebook_id from list_notebooks.');
      }
      if (context.scopedNotebookId && requested && requested !== context.scopedNotebookId) throw ownerRequired();
      context.scopedNotebookId ??= requested ?? await activeNotebookId?.() ?? null;
      if (!context.scopedNotebookId) throw authError(400, 'NOTEBOOK_REQUIRED', 'No notebook is selected.',
        'Pass notebook_id or set an active notebook with update_notebook.');
      return context.scopedNotebookId;
    }
  };
  return context;
}

export function requireUser(user, config) {
  if (user) return;
  if (config.mode === 'unconfigured') throw new ReviewError(503, 'SiteNote sign-in is not configured.');
  throw authError(401, 'SIGN_IN_REQUIRED', 'Sign in to continue with SiteNote.',
    'Sign in and use the current session cookie or send Authorization: Bearer <session token>.');
}

export function clerkCsp(frontend) {
  return ["default-src 'self'", `script-src 'self' ${frontend} https://challenges.cloudflare.com https://*.protect.clerk.com`,
    `connect-src 'self' ${frontend} https://*.protect.clerk.com:*`, "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' blob: data: https://img.clerk.com", "media-src 'self' blob:", "worker-src 'self' blob:",
    "frame-src 'self' https:", "frame-ancestors 'none'", "base-uri 'none'", "object-src 'none'", "form-action 'self'"].join('; ');
}
