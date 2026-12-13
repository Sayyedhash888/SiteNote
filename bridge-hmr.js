const hmrMaxFrame = 64 * 1024;
const hmrMaxChannels = 8;

function hmrTarget(path, protocol) {
  if (typeof path !== 'string' || path.length > 2048 || !/^\/(?![\/\\])/.test(path) ||
      /[\u0000-\u0020\u007f\\]/.test(path)) return null;
  const target = new URL(path, 'http://127.0.0.1');
  if (target.origin !== 'http://127.0.0.1' || target.hash ||
      target.pathname !== path.split('?')[0]) return null;
  if (protocol === 'vite-hmr' || protocol === 'vite-ping') {
    if (target.pathname !== '/') return null;
  } else if (protocol || !['/_next/webpack-hmr', '/ws', '/sockjs-node/websocket'].includes(target.pathname)) return null;
  return target.pathname + target.search;
}

module.exports = { hmrTarget, hmrMaxFrame, hmrMaxChannels };
