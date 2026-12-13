export const roomToken = /^[a-f0-9]{32}[\w-]{24}$/;
export const roomIdFromToken = token => typeof token === 'string' && roomToken.test(token) ? token.slice(0, 32) : null;

export function sameOriginOrAbsent(request) {
  const origin = request.headers.get('Origin');
  return origin === null || origin === new URL(request.url).origin;
}
