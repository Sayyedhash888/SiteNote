export const DEFAULT_LINK_TTL_MS = 7 * 86400000;
export const devKeyPattern = /^sn_dev_[A-Za-z0-9_-]{43}$/;
export const notebookIdPattern = /^[a-f0-9]{32}$/;

const modes = new Map([
  ['zephyr', 'client_review'], ['client', 'client_review'], ['client_review', 'client_review'],
  ['slate', 'flight_deck'], ['solo', 'flight_deck'], ['flight_deck', 'flight_deck']
]);
const sources = new Map([
  ['url', 'url'], ['live_url', 'url'], ['localhost', 'localhost'], ['local', 'localhost'],
  ['file_folder', 'file_folder'], ['file', 'file_folder']
]);
export const modeAliases = [...modes.keys()];
export const previewAliases = [...sources.keys()];
export const normalizeMode = value => modes.get(typeof value === 'string' ? value.trim().toLowerCase() : '');
export const modeLabel = mode => normalizeMode(mode) === 'flight_deck' ? 'Slate' : 'Zephyr';
export const reviewMode = mode => ({ client_review: 'client', flight_deck: 'solo' })[normalizeMode(mode)];
export const normalizePreview = value => sources.get(typeof value === 'string' ? value.trim().toLowerCase() : '');
export const reviewSource = source => ({ url: 'url', localhost: 'local', file_folder: 'file' })[normalizePreview(source)];

export function normalizeProjectSlug(name = '') {
  return name.trim().normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
}

export function normalizeSource(type, raw = '', manifest) {
  type = normalizePreview(type);
  raw = String(raw).trim();
  if (!type || !raw) return { normalized_source: '' };
  if (type === 'file_folder') {
    const folder = raw.normalize('NFKC').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const suffix = /^[a-f0-9]{64}$/.test(manifest || '') ? '#' + manifest : '';
    return { normalized_source: folder + suffix, source_origin: 'folder:' + folder };
  }
  try {
    const local = type === 'localhost';
    if (local && /^\d+$/.test(raw)) raw = 'localhost:' + raw;
    const url = new URL(raw.includes('://') ? raw : (local ? 'http://' : 'https://') + raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return { normalized_source: '' };
    if (local) {
      const port = url.port || (url.protocol === 'https:' ? '443' : '80');
      if (!['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(url.hostname) || !+port) return { normalized_source: '' };
      raw = 'http://localhost:' + port;
    } else {
      raw = url.origin;
    }
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_.*|fbclid|gclid|ref|_gl)$/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    const path = url.pathname.replace(/\/+$/, '');
    return { normalized_source: raw + (path || (local ? '' : '/')) + url.search +
      (/^#\//.test(url.hash) ? url.hash : ''), source_origin: raw };
  } catch { return { normalized_source: '' }; }
}

export function matchNotebook(notebooks, input) {
  if (input.start_fresh) return {};
  const active = notebooks.filter(row => !row.is_archived);
  if (input.selected_notebook_id) {
    return { match: active.find(row => row.notebook_id === input.selected_notebook_id) };
  }
  const sameMode = active.filter(row => normalizeMode(row.mode) === normalizeMode(input.mode));
  const sourceMatches = row => !!input.normalized_source && row.normalized_source === input.normalized_source &&
    (!row.preview_source || !input.preview_source || normalizePreview(row.preview_source) === normalizePreview(input.preview_source));
  const exact = sameMode.find(sourceMatches);
  if (exact) return { match: exact };
  const named = sameMode.find(row => input.project_slug && row.project_slug === input.project_slug);
  if (named) {
    if (!input.normalized_source || input.update_source ||
        (input.source_origin && named.source_origin === input.source_origin)) {
      return { match: named, update: !!input.normalized_source };
    }
    return { conflict: named };
  }
  return { opposite: active.find(sourceMatches) };
}

export function bridgeCommand(source, owner, origin, encodedPath = '') {
  const download = "if(Number(process.versions.node.split('.')[0])<22){console.error('SiteNote requires Node.js 22 or newer.');process.exit(1)}fetch(process.argv.at(-1)+'/bridge.js').then(r=>{if(r.ok===false)throw Error('HTTP '+r.status);return r.text()}).then(eval).catch(e=>{console.error('Bridge download failed: '+e.message);process.exitCode=1})";
  const decode = encodedPath ? "if(process.argv[1]==='--file'||process.argv[1]==='--dir')process.argv[2]=Buffer.from(process.argv[2],'base64').toString();" : '';
  const args = encodedPath ? source + ' ' + encodedPath : source;
  if (String(source).startsWith('--background ')) {
    // PowerShell 5.1 strips nested double quotes when invoking native programs.
    // The script is literal in PowerShell and POSIX shells. Keep paths encoded
    // until the child receives --file or --dir.
    const script = (decode + download).replaceAll("'", "`");
    return "node -e '" + script + "' -- " + args + ' ' + owner + " '" + origin + "'";
  }
  return 'node -e "' + decode + download + '" -- ' + args + ' ' + owner + ' "' + origin + '"';
}
