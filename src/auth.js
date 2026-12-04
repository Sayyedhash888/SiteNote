import { verifyToken } from '@clerk/backend';
import { ReviewError } from '../review-model.js';

export const userHeader = 'X-SiteNote-User';
export const agentHeader = 'X-SiteNote-Agent';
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
    /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') || '')?.[1];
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
  throw new ReviewError(401, 'Your sign-in has expired. Sign in and try again.');
}

export function requireUser(user, config) {
  if (user) return;
  if (config.mode === 'unconfigured') throw new ReviewError(503, 'SiteNote sign-in is not configured.');
  throw Object.assign(new ReviewError(401, 'Sign in to continue with SiteNote.'), { code: 'SIGN_IN_REQUIRED' });
}

export function clerkCsp(frontend) {
  return ["default-src 'self'", `script-src 'self' ${frontend} https://challenges.cloudflare.com https://*.protect.clerk.com`,
    `connect-src 'self' ${frontend} https://*.protect.clerk.com:*`, "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' blob: data: https://img.clerk.com", "media-src 'self' blob:", "worker-src 'self' blob:",
    "frame-src 'self' https:", "frame-ancestors 'none'", "base-uri 'none'", "object-src 'none'", "form-action 'self'"].join('; ');
}
