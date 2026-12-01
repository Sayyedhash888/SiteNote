const http = require('node:http');
const path = require('node:path');
const { homedir } = require('node:os');
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { createRequire } = require('node:module');
const { gunzipSync } = require('node:zlib');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createInterface } = require('node:readline');
const mime = require('mime-types');
const { viewerPage, viewerScript } = require('./bridge-viewer');
const { normalizeBridgePath } = require('./bridge-path');

const extensions = ['html', 'htm', 'pdf', 'png', 'jpg', 'jpeg', 'webp', 'svg'];
const unsupported = 'Unsupported format. Export PPT, Doc, or Figma files as PDF first for pixel-exact rendering.';
const cancelled = 'No file was selected.';
const execute = promisify(execFile);
const pdfAsset = /^(?:build\/pdf(?:\.worker)?\.min\.mjs|LICENSE|(?:cmaps|standard_fonts|iccs|wasm)\/[\w.-]+)$/;

async function pickFile() {
  const patterns = extensions.map(ext => '*.' + ext);
  const picker = process.platform === 'win32' ? ['powershell.exe', '-NoProfile', '-STA', '-Command',
    'Add-Type -AssemblyName System.Windows.Forms; $dialog = New-Object System.Windows.Forms.OpenFileDialog; ' +
    '$dialog.Filter = "Supported files|' + patterns.join(';') + '"; ' +
    'if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::OutputEncoding = [Text.Encoding]::UTF8; $dialog.FileName }'] :
    process.platform === 'darwin' ? ['osascript', '-e', 'POSIX path of (choose file of type {"public.html", "com.adobe.pdf", "public.png", "public.jpeg", "org.webmproject.webp", "public.webp", "public.svg-image"})'] :
      ['zenity', '--file-selection', '--title=Select a file to preview', '--file-filter=Supported files | ' + patterns.join(' ')];
  if (process.platform !== 'linux' || process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
    try {
      const { stdout } = await execute(picker[0], picker.slice(1), { windowsHide: true });
      if (!stdout.trim()) throw Error(cancelled);
      return stdout.replace(/\r?\n$/, '');
    } catch (error) {
      if (error.message === cancelled || /\(-128\)/.test(error.stderr || '') ||
          (process.platform === 'linux' && error.code === 1 && !error.stderr?.trim())) throw Error(cancelled);
    }
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  prompt.setPrompt('File path: ');
  prompt.prompt();
  try {
    for await (const answer of prompt) {
      const target = normalizeBridgePath(answer);
      if (target) return target;
      break;
    }
  } finally { prompt.close(); }
  throw Error(cancelled);
}

async function selectSource(mode, target) {
  if (mode === '--pick') {
    target = await pickFile();
    mode = '--file';
  } else {
    target = normalizeBridgePath(target ?? '');
    if (target === '~') target = homedir();
    else if (target.startsWith('~/')) target = path.join(homedir(), target.slice(2));
  }
  if (!target) throw Error(mode === '--file' ? 'Choose an existing local file.' : 'Choose an existing local folder.');
  const kind = path.extname(target).slice(1).toLowerCase();
  if (mode === '--file' && kind === 'designcraft') throw Error('The .designcraft format is not supported. Export it as HTML, PDF, or an image, then select the exported file.');
  if (mode === '--file' && !extensions.includes(kind)) throw Error(unsupported);
  const inaccessible = error => {
    if (['EPERM', 'EACCES'].includes(error.code)) {
      throw Error('Cannot access the selected path (' + error.code + '). Check file permissions; on macOS, allow your terminal access to Desktop or Documents in System Settings → Privacy & Security → Files and Folders.');
    }
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  };
  const root = await fs.realpath(path.resolve(target)).catch(inaccessible);
  const info = root && await fs.stat(root).catch(inaccessible);
  if (mode === '--file' ? !info?.isFile() : !info?.isDirectory()) {
    throw Error(mode === '--file' ? 'Choose an existing local file.' : 'Choose an existing local folder.');
  }
  return { root, kind, folder: mode === '--dir' };
}

function decodePreviewPath(url) {
  let pathname;
  try { pathname = decodeURIComponent(url.split('?')[0]); } catch { return; }
  if (!/^\/(?!\/)/.test(pathname) || /[\\:\x00-\x1f\x7f]/.test(pathname) ||
      pathname.split('/').some(part => /^\.{1,2}[ .]*$/.test(part))) return;
  return pathname;
}

function within(root, file) {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function finderMetadata(pathname) {
  return pathname.split(/[\\/]/).some(name => /^\.DS_Store$/i.test(name) || name.startsWith('._'));
}

function contentType(file) {
  if (/\.m?js$/i.test(file)) return 'application/javascript; charset=utf-8';
  return mime.contentType(path.extname(file)) || 'application/octet-stream';
}

async function pdfAssetBytes(name) {
  if (!pdfAsset.test(name) || name.startsWith('wasm/quickjs-eval.') || name.split('/').at(-1).startsWith('.')) return;
  if (typeof __SITENOTE_PDF_ASSETS__ !== 'undefined') {
    const assets = __SITENOTE_PDF_ASSETS__;
    return Object.hasOwn(assets, name) ? gunzipSync(Buffer.from(assets[name], 'base64')) : undefined;
  }
  const resolve = createRequire(__filename).resolve;
  return fs.readFile(path.join(path.dirname(resolve('pdfjs-dist/package.json')), name));
}

// PDF.js asks for bounded byte ranges so a document can exceed the relay's per-response limit.
function fileRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!match || (!match[1] && !match[2]) || !size) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (start < size && start <= end) return { start, end };
}

async function hostSource({ root, kind, folder }) {
  const server = http.createServer(async (req, res) => {
    const fail = status => res.writeHead(status).end();
    if (req.headers.host !== '127.0.0.1:' + server.address()?.port) return fail(403);
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    const route = decodePreviewPath(req.url);
    if (!route) return fail(403);
    if (folder && finderMetadata(route)) return fail(404);
    const wrapper = !folder && kind !== 'html' && kind !== 'htm';
    const send = (body, type) => res.writeHead(200, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' }).end(req.method === 'HEAD' ? undefined : body);
    let handle;
    try {
      if (wrapper && route === '/__sitenote_viewer.js') return send(viewerScript, 'application/javascript; charset=utf-8');
      if (!folder && kind === 'pdf' && route.startsWith('/__sitenote_pdf/')) {
        const asset = route.slice('/__sitenote_pdf/'.length);
        const bytes = await pdfAssetBytes(asset);
        return bytes ? send(bytes, contentType(asset)) : fail(404);
      }
      if (!folder && route !== '/' && route !== '/__file') return fail(404);
      const candidate = folder ? path.resolve(root, '.' + route) : root;
      if (folder && !within(root, candidate)) return fail(403);
      let file = await fs.realpath(candidate);
      if (folder ? !within(root, file) : file !== root) return fail(403);
      const info = await fs.stat(file);
      if (folder && info.isDirectory()) {
        if (!route.endsWith('/')) return res.writeHead(308, { Location: req.url.replace(/\?|$/, '/$&') }).end();
        file = await fs.realpath(path.join(file, 'index.html'));
        if (!within(root, file)) return fail(403);
      }
      if (folder && finderMetadata(path.relative(root, file))) return fail(404);
      if (!(await fs.stat(file)).isFile()) return fail(404);
      handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
      const opened = await handle.stat();
      const current = await fs.realpath(file);
      const actual = await fs.stat(current);
      if (current !== file || !opened.isFile() || opened.dev !== actual.dev || opened.ino !== actual.ino) return fail(403);
      if (wrapper && route === '/') return send(viewerPage(kind, opened.size), 'text/html; charset=utf-8');
      const type = contentType(folder ? file : 'file.' + kind);
      const binary = !/^(?:text\/(?:html|css)|application\/javascript)\b/.test(type);
      const headers = { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' };
      const range = binary && fileRange(req.headers.range, opened.size);
      if (binary) headers['Accept-Ranges'] = 'bytes';
      if (binary && req.headers.range && !range) return res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + opened.size }).end();
      if (range) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${opened.size}`;
      headers['Content-Length'] = range ? range.end - range.start + 1 : opened.size;
      res.writeHead(range ? 206 : 200, headers);
      if (req.method === 'HEAD' || !opened.size) return res.end();
      const stream = handle.createReadStream(range || {});
      handle = undefined;
      stream.on('error', () => res.destroy());
      res.once('close', () => stream.destroy());
      stream.pipe(res);
    } catch (error) {
      if (res.headersSent) res.destroy();
      else fail(['EPERM', 'EACCES', 'ELOOP'].includes(error.code) ? 403 : 404);
    } finally { await handle?.close().catch(() => {}); }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
}

module.exports = { selectSource, hostSource, decodePreviewPath };
