const $ = id => document.getElementById(id);
const root = '/__sitenote_notebook';
const modBase = document.currentScript?.src
  ? new URL('./', document.currentScript.src)
  : new URL(root + '/', document.baseURI !== 'about:blank' ? document.baseURI : location.href);
const resolveMod = p => new URL(p, modBase).href;
const reviewRoute = /^\/(owner|r)\/([^/]+)\/?$/.exec(location.pathname);
const key = reviewRoute?.[2];
const search = new URLSearchParams(location.search);
const legacyLibrary = !reviewRoute && search.get('library') === 'legacy';
const homePath = location.pathname.replace(/^\/preview\/[\w-]+(?=\/)/, '');
const classicHomeMode = !reviewRoute && document.documentElement.dataset.homeMode === 'classic';
const pendingCreateKey = 'sitenote.account.pending-notebook';
let account, accountError;
const accountReady = reviewRoute?.[1] === 'r' ? Promise.resolve() : import(resolveMod('./account.js')).then(async module => {
  account = module;
  await account.ready;
}).catch(error => { accountError = error; });
const reviewFetch = (url, options) => reviewRoute?.[1] === 'r'
  // Guest links authorize their own requests. A leftover Clerk session must
  // not turn a valid client invitation into a sign-in error.
  ? fetch(url, { ...options, credentials: 'omit' })
  : account?.signedIn() && !legacyLibrary ? account.signedFetch(url, options) : fetch(url, options);
let localSignedOut = false;
const signedOut = () => localSignedOut || (account && account.mode !== 'local' && !account.signedIn());
const localSnapshots = import(resolveMod('./local-snapshots.js'));
const reviewApi = '/api/session/' + encodeURIComponent(key || '');
const notebookModules = import(resolveMod('./notebook-library.js'));
const homeSettingsModule = !key && import(resolveMod('./home-settings.js'));
const orbitHeroModule = !key && !classicHomeMode && import(resolveMod('./orbit-hero.js'));
const isWorkspaceRoute = !key && (/^\/workspace\/?$/.test(homePath) || legacyLibrary || search.has('workspace'));
const shelfHeroModule = isWorkspaceRoute && import(resolveMod('./shelf-hero.js'));
const notebookEvidenceModule = key ? import(resolveMod('./notebook-evidence.js')) : undefined;
let bridgeCommand;
const notebookNormalization = import(resolveMod('./notebook-normalize.mjs')).then(module => {
  bridgeCommand = module.bridgeCommand;
  return module;
});
const notebookGroupsModule = import(resolveMod('./notebook-groups.mjs'));
let notebooks, evidenceSync, evidenceReady, notebookInitialization;
let historyMode = 'all';
let folderHandle, folderNotebook, folderPermissionNeeded;
const pinMatches = new Map();
const pixelMatches = new Map();
let pixelMatchKey, pixelMatchTimer, historyRoute;
let layoutMismatch = (saved, current) => saved?.width && Math.abs(saved.width - current.width) / saved.width > .35;
let reviewSessionId;
if (key) {
  const sessionKey = 'sitenote.tab.' + key.slice(0, 32);
  try {
    reviewSessionId = sessionStorage.getItem(sessionKey) || crypto.randomUUID();
    sessionStorage.setItem(sessionKey, reviewSessionId);
  } catch { reviewSessionId = crypto.randomUUID(); }
}
let draftKey, clientReview;
let canvasEditor, canvasModules, visualMarkup;
let resolvedCanvasMarks = new Map();
const showOnPreview = note => note.status !== "fixed" && note.status !== "approved" || preview.shownNote() === "note:" + note.id;
let state, filter = 'all', toastTimer, createRequest;
let guestName = '';
try { guestName = localStorage.getItem('sitenote.guestName.v1') || ''; } catch {}
let unreadReplies = false;
function identity() { return guestName || 'Client'; }
function renderIdentity(edit = false) {
  $('identity-name').textContent = identity();
  $('identity-initial').textContent = identity().charAt(0).toUpperCase();
  $('identity-banner').hidden = !edit;
  $('guest-name').value = guestName;
}
$('identity-chip').onclick = event => {
  setNotesOpen(true, event.currentTarget);
  renderIdentity(true);
  $('guest-name').focus({ preventScroll: true });
};
$('guest-name').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    $('save-guest-name').click();
  }
});
$('save-guest-name').onclick = () => {
  guestName = $('guest-name').value.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim().slice(0, 60);
  try { localStorage.setItem('sitenote.guestName.v1', guestName); } catch {}
  renderIdentity();
  statusMessage(guestName ? 'Name saved.' : 'Using the default client name.');
  $('close-notes').focus({ preventScroll: true });
};
let ownerSettingsStorage;
try { ownerSettingsStorage = window.localStorage; } catch {}
let ownerSettings = loadOwnerSettings(ownerSettingsStorage);

function statusMessage(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 4300);
}
function changeText(node, value) {
  if (node.textContent !== value) node.textContent = value;
}
async function api(path, body, method = 'POST', keepalive = false) {
  let response;
  try {
    const json = body && JSON.stringify(body);
    const scoped = reviewSessionId ? { 'X-Review-Session': reviewSessionId } : {};
    response = await reviewFetch(root + path, body ? {
      method, headers: { 'Content-Type': 'application/json', ...scoped },
      body: json, signal: AbortSignal.timeout(20000),
      ...(keepalive && new Blob([json]).size <= 60 * 1024 ? { keepalive: true } : {})
    } : { headers: scoped, signal: AbortSignal.timeout(10000) });
  } catch {
    throw Error('The notebook could not be reached. Check your connection and try again.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(Error(data.message || data.error || 'SiteNote could not complete this request. Try again.'), { status: response.status, ...data });
  return data;
}
function newId() { return crypto.randomUUID(); }
function updateSource() {
  const source = $('create').elements.source.value;
  $('url-fields').hidden = source !== 'url';
  $('local-fields').hidden = source !== 'local';
  $('url').required = source === 'url';
  $('port').required = source === 'local';
  $('file-hint').hidden = source !== 'file';
  $('file-fields').hidden = source !== 'file';
  $('local-client-warning').hidden = source !== 'local' || $('create').elements.mode.value === 'solo';
  for (const id of ['url', 'port']) $(id).removeAttribute('aria-invalid');
  $('create-error').textContent = '';
}
function updateCreateButton() {
  if ($('create-button').disabled) return;
  const match = notebooks?.syncLabel();
  const solo = $('create').elements.mode.value === 'solo';
  $('create-button').firstChild.textContent = legacyLibrary ? 'Open saved notebook' :
    signedOut() ? (solo ? 'Start a temporary notebook' : 'Sign in to create a client link') :
    (match ? 'Resume ' : 'Create ') + (solo ? 'Slate' : 'Zephyr');
  $('temporary-home-note').hidden = !signedOut();
  $('temporary-home-note').textContent = solo ? 'Temporary Slate notebooks expire after one hour or sooner if the server restarts. Sign in to save your work.' :
    'Sign in to save your Zephyr notebook and create a link for your client.';
}
$('create').addEventListener('change', event => {
  if (['mode', 'source'].includes(event.target.name)) updateSource();
  if (event.target.name === 'mode' && !$('create-button').disabled) updateCreateButton();
});
updateSource();
updateCreateButton();

function fieldError(id, message, output) {
  $(id).setAttribute('aria-invalid', 'true');
  $(id).setAttribute('aria-errormessage', output);
  $(output).textContent = message;
  $(id).focus();
}
for (const id of ['name', 'url', 'port', 'note', 'feedback', 'reviewer-name']) {
  $(id).addEventListener('input', ({ target }) => {
    if (!target.hasAttribute('aria-invalid')) return;
    target.removeAttribute('aria-invalid');
    const output = target.getAttribute('aria-errormessage');
    if (output) $(output).textContent = '';
  });
}

async function submitNotebook(extra = {}, openInvite = false) {
  if ($('create-button').disabled) return;
  const source = $('create').elements.source.value;
  const name = $('name').value.trim();
  const button = $('create-button');
  if (!name) return fieldError('name', 'Enter a project name.', 'create-error');
  button.disabled = true;
  $('create-error').textContent = '';
  button.firstChild.textContent = 'Opening notebook…';
  try {
    const enabled = await (await notebookInitialization).ready;
    if (enabled) await notebooks.readyFolder();
    const { normalizeSource } = await notebookNormalization;
    const draft = notebooks.input();
    const existing = notebooks.matching().match;
    if (legacyLibrary && !existing) throw Error('Open the account library to create a notebook.');
    const owner = notebooks.localOwner(existing);
    if (owner) {
      location.assign('/owner/' + encodeURIComponent(owner));
      return;
    }
    let url = $('url').value.trim();
    if (url && !url.includes('://')) url = 'https://' + url;
    const local = normalizeSource('localhost', $('port').value);
    const port = Number(local.source_origin?.split(':').at(-1));
    if (!existing) {
      if (source === 'url' && url) {
        let previewUrl;
        try { previewUrl = new URL(url); } catch {}
        if (previewUrl?.protocol !== 'https:' || previewUrl.origin === location.origin) {
          return fieldError('url', 'Enter a public HTTPS preview URL.', 'create-error');
        }
      }
      if (source === 'local' && !port) return fieldError('port', 'Enter a loopback address or a port between 1 and 65535.', 'create-error');
    }
    const details = enabled ? { ...draft, ...extra } : { name, source, mode: $('create').elements.mode.value,
      ...(source === 'url' ? { url } : source === 'local' ? { port } : {}) };
    if (signedOut() && details.mode === 'client') {
      try { sessionStorage.setItem(pendingCreateKey, JSON.stringify({ ...details, folderLabel: $('folder-label').value })); } catch {}
      account.startSignIn();
      return;
    }
    const signature = JSON.stringify(details);
    if (createRequest?.signature !== signature) createRequest = { signature, operationId: newId() };
    const result = enabled ? await notebooks.request('/api/notebooks/open-or-create', details, { idempotencyKey: createRequest.operationId }) :
      await api('/api/sessions', { ...details, ...(signedOut() ? { temporary: true } : {}), operationId: createRequest.operationId });
    if (enabled) {
      await notebooks.rememberFolder(result.notebook_id);
      notebooks.changed(result.notebook_id);
    }
    location.assign('/owner/' + result.owner + (openInvite && result.guest ? '?invite=1' : ''));
  } catch (error) {
    if (error.code === 'SOURCE_CONFLICT') notebooks.conflict(error.notebook, submitNotebook);
    else $('create-error').textContent = error.message;
  } finally {
    button.disabled = false;
    updateCreateButton();
  }
}
$('create').onsubmit = event => {
  event.preventDefault();
  void submitNotebook();
};

function restorePendingNotebook() {
  let pending;
  try {
    pending = JSON.parse(sessionStorage.getItem(pendingCreateKey));
    sessionStorage.removeItem(pendingCreateKey);
  } catch {}
  if (!pending) return false;
  $('name').value = pending.name || '';
  $('create').elements.source.value = pending.source;
  $('url').value = pending.url || '';
  $('port').value = pending.port || '';
  $('folder-label').value = pending.folderLabel || '';
  $('create').elements.mode.value = signedOut() ? 'solo' : pending.mode;
  updateSource();
  updateCreateButton();
  return true;
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}
function svg(tag, attributes = {}) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}
function strokeOverlay(strokes, width, height) {
  const overlay = svg('svg', { viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' });
  for (const { points, size } of strokes) {
    if (!points.length) continue;
    const positions = points.map(([x, y]) => `${x * width / 100},${y * height / 100}`);
    if (positions.length === 1) positions.push(`${points[0][0] * width / 100 + .01},${points[0][1] * height / 100}`);
    const weight = Math.max(1.5, Math.min(width, height) * size / 100);
    for (const [stroke, lineWidth] of [['white', weight + 2], ['#151515', weight]]) {
      overlay.append(svg('polyline', { points: positions.join(' '), stroke, 'stroke-width': lineWidth, fill: 'none',
        'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    }
  }
  return overlay;
}
async function loadReviewSnapshot(snapshot, review = state) {
  const storage = await localSnapshots;
  const cachedId = snapshot.bytes && review?.roomId ? review.roomId + '/' + snapshot.id : snapshot.id;
  let blob = snapshot.blob || snapshot.url ? storage.imageBlob(snapshot) : review?.notebookId
    ? await (await notebookEvidenceModule).fetchNotebookAsset(review.notebookId, snapshot.id, key, reviewFetch)
    : review?.temporary ? undefined : await storage.loadSnapshot(cachedId);
  if (!blob && review?.roomId) {
    const response = await reviewFetch(root + '/api/rooms/' + encodeURIComponent(review.roomId) +
      '/snapshots/' + encodeURIComponent(snapshot.id), {
      headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(10000)
    });
    if (response.ok && response.headers.get('Content-Type') === 'image/webp') {
      blob = await response.blob();
      if (!review.temporary) void storage.cacheSnapshot(cachedId, blob);
    }
  }
  if (!blob) throw Error('Snapshot unavailable.');
  return { blob, storage };
}

function holdNoteSnapshot(note, blob) {
  if (state?.local || !note.canvasComposited || !note.before ||
      !state?.notes.some(item => item.id === note.id && item.before?.id === note.before.id) ||
      clientReview?.dirty() || clientReview?.phase() === 'COMMITTING_TO_BROWSE') return;
  preview.setMode('browse', true);
  canvasEditor?.browse();
  preview.showCapturedView({ blob }, note.before.id);
}

async function restoreHeldSnapshot() {
  const id = preview.heldSnapshot();
  if (!id || state?.local) return;
  const note = state?.notes.find(item => item.before?.id === id && item.canvasComposited);
  if (!note) return;
  const url = state.url;
  try {
    const { blob } = await loadReviewSnapshot(note.before);
    if (preview.heldSnapshot() === id && state?.url === url && !preview.capturedView()) holdNoteSnapshot(note, blob);
  } catch {}
}

function snapshotFigure(label, snapshot, { id, strokes = [], text, textPosition, textAnnotations, viewport,
  thumbnail = false, pin, canvasComposited, hasCanvasSketch, onImage } = {}) {
  const labels = textAnnotations?.length ? textAnnotations : textPosition ? [{ text, position: textPosition }] : [];
  const hasMarkup = hasCanvasSketch || strokes.some(stroke => stroke.points?.length) || labels.length > 0;
  if (!snapshot && !hasMarkup) return node('p', 'hint snapshot-notice', 'No snapshot was saved for this view.');

  const figure = node('figure', 'snapshot');
  figure.append(node('figcaption', '', snapshot ? `${label} · ${snapshot.viewport.width} × ${snapshot.viewport.height}` : label));
  const notice = node('p', 'hint snapshot-notice', snapshot ? 'Loading snapshot…' : 'No snapshot was saved for this view.');
  figure.append(notice);
  notice.hidden = thumbnail && (!!snapshot || !!hasCanvasSketch);
  const container = node('div', 'snapshot-image');
  const { width, height } = snapshot || viewport || { width: 900, height: 550 };
  const imageHeight = thumbnail ? '90px' : snapshot?.blob || snapshot?.url ? '44dvh' : 'var(--snapshot-height, 55dvh)';
  container.style.width = `min(100%, ${width}px, calc(${imageHeight} * ${width / height}))`;
  if (hasMarkup) {
    container.style.aspectRatio = width + ' / ' + height;
    const sketch = strokeOverlay(strokes, width, height);
    container.append(sketch);
    for (const { text: value, position } of labels) {
      const annotation = node('span', 'snapshot-text', value);
      positionNoteLabel(annotation, position);
      container.append(annotation);
    }
  }
  function showSketch() {
    if (!hasMarkup) return;
    container.classList.add('snapshot-sketch');
    if (!container.querySelector('.snapshot-sketch-content')) {
      const content = node('div', 'snapshot-sketch-content');
      content.append(...container.childNodes);
      container.append(content);
      if (hasCanvasSketch) {
        const canvas = node('canvas', 'note-canvas-sketch');
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', 'Drawing saved with this note');
        content.prepend(canvas);
        Promise.all([api(reviewApi + '/notes/' + encodeURIComponent(id) + '/sketch', undefined, 'GET'), import(resolveMod('./canvas-render.mjs'))])
          .then(([{ shapes }, { paintSketch }]) => paintSketch(canvas, shapes, viewport, pin?.scroll))
          .catch(() => {
            canvas.remove();
            notice.textContent = 'Saved drawing is unavailable.';
            notice.hidden = false;
          });
      }
    }
    container.style.width = thumbnail ? `min(100%, calc(90px * ${width / height}))` :
      `min(100%, ${width}px, calc(65dvh * ${width / height}))`;
    figure.append(container);
  }
  if (!snapshot) showSketch();
  if (snapshot && pin && !thumbnail && (!canvasComposited || state?.local)) {
    const point = node('span', 'historical-pin');
    point.setAttribute('aria-label', 'Original pin location');
    point.style.left = pin.point[0] + '%';
    point.style.top = pin.point[1] + '%';
    container.append(point);
  }
  if (snapshot) {
    loadReviewSnapshot(snapshot).then(async ({ blob, storage }) => {
      const image = node('img');
      image.alt = label + (hasMarkup ? ', with reviewer annotations' : '');
      image.width = width;
      image.height = height;
      const url = URL.createObjectURL(blob);
      try {
        image.src = url;
        await image.decode();
        if (!figure.isConnected) return;
        notice.hidden = true;
        if (canvasComposited) for (const visual of container.querySelectorAll('svg, .snapshot-text')) visual.remove();
        container.prepend(image);
        if (!container.isConnected) figure.append(container);
        onImage?.(blob);
        if (snapshot.id && !thumbnail) {
          const download = node('button', 'button', 'Download WebP');
          download.type = 'button';
          download.setAttribute('aria-label', 'Download ' + label.toLowerCase() + ' WebP');
          download.onclick = () => storage.downloadSnapshot(blob, snapshot.id);
          figure.append(download);
        }
      } finally { URL.revokeObjectURL(url); }
    }).catch(() => {
      if (!figure.isConnected) return;
      notice.textContent = 'Snapshot is unavailable.';
      notice.hidden = false;
      if (!hasMarkup) return figure.replaceWith(notice);
      showSketch();
    });
  }
  return figure;
}
function comparison(container, note, after = note.after, onImage) {
  container.replaceChildren(snapshotFigure(!note.before && note.hasCanvasSketch ? 'Saved markup' : 'Before', note.before, { ...note, onImage }));
  if (after) container.append(snapshotFigure('After', after));
  if (note.before && after && !screenshots.matches(after.width, after.height, note.before)) {
    container.append(node('p', 'hint', 'The snapshots have different proportions. Each is shown at its original aspect ratio.'));
  } else if (note.before && after && ['width', 'height'].some(edge => note.before.viewport[edge] !== after.viewport[edge])) {
    container.append(node('p', 'hint', 'The snapshots were captured at different viewport sizes.'));
  }
}
function statusName(status) { return { open: 'Open', fixed: 'Fixed', approved: 'Approved' }[status] || 'Open'; }
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
function dateLabel(value) {
  const date = new Date(value);
  return Number.isNaN(+date) ? 'Unknown date' : dateFormat.format(date);
}
const roleName = role => role === 'owner' ? 'Developer' : role === 'guest' ? 'Client' : 'Earlier review';

const replyDrafts = new Map();
const pendingThumbnails = new WeakMap();
const thumbnailObserver = typeof IntersectionObserver === 'function' && new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting || !target.isConnected) continue;
    thumbnailObserver.unobserve(target);
    pendingThumbnails.get(target)?.();
    pendingThumbnails.delete(target);
  }
});
function refreshAiAction(hasDraft = clientReview?.dirty()) {
  $('send-note-to-ai').hidden = state?.role !== 'owner' ||
    !(hasDraft || state.notes?.some(note => note.status === 'open'));
}

function renderNotes() {
  // Read once before rebuilding the cards, rather than laying out each partial list.
  const pinViewport = state.local && state.notes.some(note => note.livePin || note.pin) ? preview.viewport() : null;
  refreshAiAction();
  const list = $('notes');
  if (thumbnailObserver) thumbnailObserver.disconnect();
  const existingThumbs = new Map([...list.querySelectorAll('.snapshot-thumb')].map(thumb => [thumb.dataset.preview, thumb]));
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  const selection = focused?.matches('.reply-input') ? [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] : null;
  const noteIds = new Set(state.notes.map(note => note.id));
  for (const id of replyDrafts.keys()) if (!noteIds.has(id)) replyDrafts.delete(id);
  const expanded = new Set([...list.querySelectorAll('details[open]')].map(item => item.closest('article').dataset.id + ':' + item.className));
  $('count').textContent = state.notes.length;
  $('notes-count').textContent = state.notes.length;
  $('notes-count').hidden = !state.notes.length;
  $('client-notes-count').textContent = state.notes.length;
  $('review-draft-context').hidden = state.role !== 'guest' || !clientReview?.dirty();
  if (!state.notes.length) { filter = 'all'; $('search').value = ''; }
  $('search').hidden = !state.notes.length;
  document.querySelector('.filters').hidden = !state.notes.length;
  for (const button of document.querySelectorAll('[data-filter]')) {
    const value = button.dataset.filter;
    button.setAttribute('aria-pressed', String(value === filter));
    const count = value === 'all' ? state.notes.length : state.notes.filter(note => note.status === value).length;
    button.replaceChildren(value === 'all' ? 'All' : statusName(value), node('span', 'filter-count', String(count)));
  }
  const search = $('search').value.trim().toLocaleLowerCase();
  const notes = state.notes.filter(note => (filter === 'all' || filter === note.status) &&
    (historyMode !== 'resolved' || note.status !== 'open') &&
    (historyMode !== 'page' || (note.livePin?.route || note.pin?.route || note.anchor?.page || '/') === currentNotebookRoute()) &&
    (!search || [note.text, note.author, ...(note.textAnnotations || []).map(label => label.text),
      ...(note.replies || []).flatMap(reply => [reply.text, reply.author]),
      ...note.history.flatMap(event => [event.feedback, event.summary, event.reviewerName])].some(text => text?.toLocaleLowerCase().includes(search))));
  changeText($('result-count'), notes.length + (notes.length === 1 ? ' note' : ' notes') + ' shown');
  const cards = [];
  if (!notes.length) {
    const blank = node('div', 'empty-notes');
    blank.append(node('strong', '', state.notes.length ? 'No matching notes' : state.role === 'guest' ? 'No shared notes yet' : 'No notes yet'),
      node('p', '', state.notes.length ? 'Try another status or search.' : 'Browse the preview, then draw a mark or describe what needs to change.'));
    if (state.notes.length) {
      const reset = node('button', 'button', 'Show all notes');
      reset.type = 'button';
      reset.onclick = () => {
        filter = 'all';
        $('search').value = '';
        renderNotes();
        $('search').focus();
      };
      blank.append(reset);
    }
    cards.push(blank);
  }
  const seenSessions = new Set();
  const order = [...notes].reverse();
  function sessionLabel(entry, count) {
    const actor = { dev: 'Dev', client: 'Client', guest: 'Client', mcp: 'Agent' }[entry?.actor_role];
    return entry ? [dateLabel(new Date(entry.started_at).toISOString()), actor, count + (count === 1 ? ' note' : ' notes')].join(' · ') :
      'Earlier feedback · ' + count;
  }
  if (historyMode === 'sessions') {
    const started = new Map((state.sessions || []).map(session => [session.session_id, session.started_at]));
    order.sort((a, b) => (started.get(b.sessionId) || 0) - (started.get(a.sessionId) || 0));
  }
  for (const note of order) {
    if (historyMode === 'sessions' && !seenSessions.has(note.sessionId)) {
      const entry = state.sessions?.find(session => session.session_id === note.sessionId);
      const count = order.filter(item => item.sessionId === note.sessionId).length;
      cards.push(node('h3', 'session-group', sessionLabel(entry, count)));
      seenSessions.add(note.sessionId);
    }
    const card = node('article', 'note-card');
    card.dataset.id = note.id;
    card.dataset.status = note.status;
    card.classList.toggle('selected-markup', preferredMarkup === 'note:' + note.id);
    card.addEventListener('click', event => {
      if (preferredMarkup !== 'note:' + note.id) {
        preferredMarkup = 'note:' + note.id;
        for (const other of list.querySelectorAll('.note-card')) other.classList.toggle('selected-markup', other === card);
        renderLiveDrafts();
      }
      if (!event.target.closest('a, button, input, textarea, select, summary, details, .snapshot-thumb')) openPin();
    });
    const meta = node('div', 'note-meta');
    const timestamp = node('time', '', dateLabel(note.created));
    timestamp.dateTime = note.created || '';
    const name = note.author === 'owner' || note.author === 'guest' ? roleName(note.author) : note.author || roleName(note.role);
    const author = node('strong', 'note-author', name);
    author.title = name;
    const byline = node('div', 'note-byline');
    byline.append(author, timestamp);
    meta.append(byline, node('span', 'badge', statusName(note.status)));
    card.append(meta, node('p', 'note-description', note.text));
    if (note.anchor && !state.local) {
      const page = new URL(state.url);
      page.pathname = note.anchor.page;
      page.search = '';
      page.hash = note.anchor.elementId ? encodeURIComponent(note.anchor.elementId) : '';
      const link = node('a', 'button', 'Open marked page');
      link.href = page.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      card.append(link);
    }
    const labels = (note.textAnnotations || []).map(label => label.text);
    const hasMarkup = note.hasCanvasSketch || note.strokes.length || labels.length || note.textPosition;
    const hasEvidence = note.before || note.after || hasMarkup;
    const evidenceTitle = note.before || note.after ? 'Snapshot comparison' : 'Saved markup';
    if (labels.length && labels.join('\n') !== note.text) {
      const annotations = node('ul', 'note-annotations');
      for (const label of labels) annotations.append(node('li', '', label));
      card.append(annotations);
    }
    function button(label, id, click, strong = false) {
      const control = node('button', 'button' + (strong ? ' dark' : ''), label);
      control.type = 'button';
      control.dataset.action = id;
      control.onclick = click;
      return control;
    }
    function compare(title, after) {
      const dialog = $('compare-dialog');
      dialog.classList.toggle('compact', !note.before && !after);
      dialog.classList.toggle('snapshot-lightbox', !!note.before);
      $('compare-title').textContent = title;
      $('compare-note').textContent = note.text;
      comparison($('compare-body'), note, after, blob => {
        if (dialog.open) holdNoteSnapshot(note, blob);
      });
      $('historical-actions').hidden = !note.pin;
      $('repin-note').hidden = state.role !== 'owner' || !state.local;
      $('compare-live').hidden = !canRenderRoom() && !preview.canSnapshot() && !screenshots.canCapturePreview();
      $('compare-live').textContent = 'Compare with live view';
      $('compare-live').onclick = () => void compareLiveNote(note);
      $('repin-note').onclick = () => repinNote(note);
      dialog.showModal();
    }
    const pin = note.livePin || note.pin;
    if (pin?.element) card.append(node('code', 'cloud-selector', pin.element.selector));
    function openPin() {
      if (pin?.element && cloud?.locate(note.id)) return;
      if (hasEvidence) {
        compare(evidenceTitle, note.after);
        return;
      }
      if (!pin) return;
      if (pin.route === currentNotebookRoute() && pinMatches.has(note.id)) {
        if (!showOnPreview(note)) preview.showNote('note:' + note.id);
        if (pin.dom?.key && preview.focusTarget({ ...pin.dom, notebookPin: true })) {
          pulsePin(note.id);
        } else pulsePin(note.id);
      } else statusMessage('SiteNote could not locate this pin in the current preview.');
    }
    if (pin && !state.local && note.before) card.append(button('Locate pin', 'locate', openPin));
    if (pin && state.local) {
      const status = pin.route !== currentNotebookRoute() ? 'Other page · ' + pin.route :
        layoutMismatch(pin.viewport, pinViewport) ? 'Captured at ' + pin.viewport.width + '×' + pin.viewport.height :
          pinMatches.has(note.id) ? 'On current view' : 'Layout changed';
      const badge = node('span', 'pin-status hint', status);
      badge.dataset.pinStatus = note.id;
      card.append(badge, button('Locate pin', 'locate', openPin));
      if (pin.route !== currentNotebookRoute() && state.local) card.append(button('Open marked page', 'route', () => {
        guardViewChange(() => {
          if (preview.navigate(pin.route)) return;
          if (hasEvidence) compare(evidenceTitle, note.after);
          else statusMessage('The marked page could not be opened.');
        });
      }));
    }
    if (hasEvidence) {
      const title = note.after ? 'Snapshot comparison' : note.before ? 'Before snapshot' : 'Saved markup';
      const view = button(note.after ? 'Compare snapshots' : note.before ? 'View snapshot' : 'View markup', 'view',
        () => compare(title, note.after));
      const thumbs = node('div', 'snapshot-thumbs');
      for (const [label, asset, markup] of [['Before', note.crop || note.before, note.crop ? {} : note], ['After', note.after, {}]]) {
        if (!asset && (label !== 'Before' || !note.hasCanvasSketch)) continue;
        const thumbnailKey = [note.id, label, asset?.id || 'sketch'].join(':');
        const thumb = existingThumbs.get(thumbnailKey) || node('div', 'snapshot-thumb');
        thumb.dataset.preview = thumbnailKey;
        if (!thumb.hasChildNodes()) {
          const load = () => thumb.replaceChildren(snapshotFigure(asset ? label : 'Saved markup', asset, { ...markup, thumbnail: true }));
          if (thumbnailObserver) {
            pendingThumbnails.set(thumb, load);
            thumbnailObserver.observe(thumb);
          } else load();
        }
        thumb.onclick = () => view.click();
        thumbs.append(thumb);
      }
      if (thumbs.hasChildNodes()) card.append(thumbs);
      card.append(view);
    }
    if (markupTarget(note)) {
      card.append(button('Show on site', 'jump', () => jumpToMarkup('note:' + note.id, note)));
    }
    if (state.role === 'owner') {
      if (note.status === 'open') card.append(button('Send to AI', 'ai', event => queueAiNote(note, event.currentTarget)));
      if (note.aiRequestedAt || note.aiAcceptedAt) card.append(node('p', 'hint ai-delivery-status', note.aiAcceptedAt ? 'Accepted by OpenCode' : 'Queued in MCP'));
    }
    if (state.role === 'owner' && (note.status === 'open' || (note.status === 'fixed' && !note.after))) {
      card.append(button(note.status === 'fixed' ? 'Attach after snapshot' : 'Mark fixed', 'fixed',
        event => openAction('fixed', note, event.currentTarget), true));
    }
    if (note.status === 'fixed' && !note.after) card.append(node('p', 'hint', 'Waiting for an after snapshot before approval.'));
    if ((state.role === 'guest' || state.mode === 'solo') && note.status === 'fixed') {
      if (note.after) card.append(button('Looks good', 'approved', event => openAction('approved', note, event.currentTarget), true));
      card.append(button('Reopen note', 'open', event => openAction('open', note, event.currentTarget)));
    }
    const thread = node('div', 'reply-thread');
    const replies = note.replies || [];
    const earlier = node('details', 'earlier-replies');
    if (replies.length > 3) {
      const summary = node('summary', '', 'Earlier replies (' + (replies.length - 2) + ')');
      summary.dataset.action = 'earlier-replies';
      earlier.open = expanded.has(note.id + ':earlier-replies') || !!search;
      earlier.append(summary);
      thread.append(earlier);
    }
    for (const [index, reply] of replies.entries()) {
      const row = node('div', 'reply-row');
      const avatar = node('span', 'avatar', (reply.author || 'C').charAt(0).toUpperCase());
      const content = node('div', 'reply-content');
      const when = Math.max(0, Math.floor((Date.now() - Date.parse(reply.createdAt)) / 60000));
      const heading = node('div', 'reply-heading');
      heading.append(node('strong', '', reply.author), node('span', 'role-pill', reply.role === 'owner' ? 'Dev' : 'Client'),
        node('span', 'hint', when < 1 ? 'Just now' : when < 60 ? when + 'm ago' : when < 1440 ? Math.floor(when / 60) + 'h ago' : Math.floor(when / 1440) + 'd ago'));
      content.append(heading, node('p', '', reply.text));
      row.append(avatar, content);
      (replies.length > 3 && index < replies.length - 2 ? earlier : thread).append(row);
    }
    if (replies.length >= 50) {
      thread.append(node('p', 'hint', 'This thread has reached 50 replies. Start a new note to continue.'));
    } else {
      const composer = node('details', 'reply-composer');
      const toggle = node('summary', '', 'Reply');
      toggle.dataset.action = 'reply-toggle';
      composer.open = expanded.has(note.id + ':reply-composer') || !!replyDrafts.get(note.id)?.text;
      composer.append(toggle, replyComposer(note.id));
      thread.append(composer);
    }
    card.append(thread);
    if (note.history.length || note.legacy) {
      const details = node('details', 'activity');
      details.open = expanded.has(note.id + ':activity');
      const summary = node('summary', '', 'Activity');
      summary.dataset.action = 'activity';
      const history = node('ol', 'history');
      if (note.legacy) {
        history.append(node('li', '', note.legacyStatus === 'ready' ?
          'Imported from the demo. Attach an after snapshot to request approval.' : 'Imported from the demo without a before snapshot.'));
      }
      for (const event of note.history) {
        const description = event.evidence ? 'attached after snapshot' :
          event.to === 'fixed' ? 'marked fixed' : event.to === 'open' ? 'requested more work' : 'approved';
        const entry = node('li', '', (event.reviewerName || roleName(event.by)) + ' ' + description + ' · ' + dateLabel(event.at));
        if (event.replayedPreview) entry.append(node('p', 'hint', 'After image from an automated preview replay.'));
        if (event.feedback) entry.append(node('p', '', event.feedback));
        if (event.summary) entry.append(node('p', '', event.summary));
        if (event.snapshot && event.snapshot.id !== note.after?.id) {
          entry.append(button('View earlier fix', 'history-' + event.snapshot.id, () => compare('Earlier fix', event.snapshot)));
        }
        history.append(entry);
      }
      details.append(summary, history);
      card.append(details);
    }
    if (state.role === 'owner' || note.role === 'guest') {
      const remove = button('Delete note', 'delete', event => deleteNote(note, event.currentTarget));
      remove.classList.add('quiet-action');
      card.append(remove);
    }
    cards.push(card);
  }
  if (historyMode === 'sessions' && filter === 'all' && !search) {
    for (const entry of state.sessions || []) {
      if (!seenSessions.has(entry.session_id)) cards.push(node('p', 'session-group hint', sessionLabel(entry, 0)));
    }
  }
  const panel = $('review-panel');
  const scroll = panel.scrollTop;
  list.replaceChildren(...cards);
  if (focused) panel.scrollTop = scroll;
  if (focused && focused !== list) {
    const card = cards.find(item => item.dataset.id === focused.closest('article')?.dataset.id);
    const replacement = [...(card?.querySelectorAll('[data-action]') || [])].find(item => item.dataset.action === focused.dataset.action);
    (replacement || list).focus({ preventScroll: true });
    if (replacement && selection) replacement.setSelectionRange(...selection);
  }
}
function replyComposer(noteId) {
  let draft = replyDrafts.get(noteId);
  if (!draft) {
    draft = { text: '', sending: false, error: '' };
    replyDrafts.set(noteId, draft);
  }
  const group = node('div');
  const form = node('form', 'reply-form');
  const input = node('input', 'reply-input');
  input.value = draft.text;
  input.maxLength = 1000;
  input.placeholder = 'Write a reply…';
  input.setAttribute('aria-label', 'Reply to note');
  input.dataset.action = 'reply-input';
  const send = node('button', 'button reply-send', 'Send');
  send.type = 'submit';
  send.dataset.action = 'reply-send';
  const message = node('p', 'error');
  message.setAttribute('role', 'alert');
  form.append(input, send);
  group.append(form, message);
  const quick = node('div', 'quick-replies');
  if (state.role === 'owner') {
    for (const text of ['Fixed, please check', 'Updated on preview', 'Can you clarify?']) {
      const chip = node('button', 'button', text);
      chip.type = 'button';
      chip.onclick = () => { input.value = draft.text = text; form.requestSubmit(); };
      quick.append(chip);
    }
    group.append(quick);
  }
  // A live room update can replace this form while the request is in flight.
  draft.update = () => {
    if (input.value !== draft.text) input.value = draft.text;
    input.readOnly = draft.sending;
    send.textContent = draft.sending ? 'Sending…' : 'Send';
    send.disabled = draft.sending || !draft.text.trim();
    quick.hidden = !!draft.text || draft.sending;
    changeText(message, draft.error);
  };
  input.oninput = () => {
    draft.text = input.value;
    draft.error = '';
    draft.update();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const text = draft.text.trim();
    if (!text || draft.sending) return;
    if (draft.request?.text !== text) draft.request = { text, author: state.role === 'guest' ? identity() : 'Dev', operationId: newId() };
    draft.sending = true;
    draft.error = '';
    draft.update();
    try {
      await api(reviewApi + '/notes/' + encodeURIComponent(noteId) + '/replies', draft.request);
      draft.text = '';
      draft.request = null;
      await refreshState();
    } catch (error) { draft.error = error.message; }
    finally { draft.sending = false; draft.update(); }
  };
  draft.update();
  return group;
}
for (const button of document.querySelectorAll('[data-filter]')) button.onclick = () => { filter = button.dataset.filter; renderNotes(); };
$('history-filter').onchange = event => { historyMode = event.target.value; renderNotes(); };
$('search').addEventListener('input', renderNotes);

let pending = {};
let draftReady = false, persistTimer;
function persist(typing = false) {
  if (!draftReady) return;
  clientReview?.update();
  if (typing === true) {
    clientReview?.update();
    clearTimeout(persistTimer);
    persistTimer = setTimeout(persist, 400);
    return;
  }
  clearTimeout(persistTimer);
  persistTimer = undefined;
  const text = $('note').value;
  const annotations = clientReview ? [] : preview.draftAnnotations();
  const hiddenNotes = preview.hiddenNotes();
  const hasDraft = text || annotations.length || Object.keys(pending).length;
  if (state.temporary) {
    changeText($('draft-status'), hasDraft ? 'Draft kept until this page closes' : '');
  } else {
    try {
      if (Object.keys(pending).length || hiddenNotes.length || (!clientReview && hasDraft)) sessionStorage.setItem(draftKey, JSON.stringify({ text: clientReview ? '' : text, annotations, hiddenNotes, pending: Object.entries(pending).map(([name, draft]) => {
        if (!draft.snapshot?.data) return [name, draft];
        const { data, ...snapshot } = draft.snapshot;
        return [name, { ...draft, snapshot }];
      }) }));
      else sessionStorage.removeItem(draftKey);
      changeText($('draft-status'), hasDraft ? 'Draft kept in this tab' : '');
    } catch {
      changeText($('draft-status'), 'Draft kept until this page closes');
    }
  }
  $('note-length').textContent = text.length + ' / 500';
  clientReview?.update();
}
window.addEventListener('pagehide', () => { if (persistTimer) persist(); });
const preview = createPreview({
  notebook: () => !!state?.notebookId,
  capturedViewKey: () => state && !state.temporary && !state.local
    ? 'sitenote.captured-view:' + state.roomId + ':' + state.role : undefined,
  startDrawing: tool => {
    if (!canvasEditor?.usesTools()) return false;
    canvasEditor.begin(tool);
    return true;
  },
  drawingTool: () => canvasEditor?.tool(),
  drawingDraft: () => canvasEditor?.isDirty(),
  clearDrawing: () => {
    if (!canvasEditor?.isDirty()) return;
    const draft = canvasEditor.draft();
    canvasEditor.wipe();
    return draft;
  },
  restoreDrawing: draft => canvasEditor?.restore(draft),
  changed: persist, moved: () => {
    if (['marker', 'text'].includes(preview.mode())) canvasEditor?.legacy();
    canvasEditor?.render();
    clientReview?.update();
  }, resized: renderLiveDrafts,
  notify: statusMessage, health: renderPreviewStatus, editingText: () => setNotesOpen(false), liveChanged: renderLiveDrafts,
  clientMark: () => clientReview?.mark(), clientBrowse: () => {
    if (!clientReview) return;
    void clientReview.browse();
    return false;
  },
  beforeViewChange: guardViewChange, canEdit: () => !preview.capturedView() && clientReview?.phase() !== 'COMMITTING_TO_BROWSE'
});
function guardViewChange(action) {
  if (!clientReview?.dirty() && clientReview?.phase() !== 'COMMITTING_TO_BROWSE') return action();
  const dialog = $('switch-view-dialog');
  if (dialog.open) return;
  dialog.returnValue = 'cancel';
  dialog.addEventListener('close', async () => {
    if (dialog.returnValue === 'save') await clientReview.browse({ afterCapture: action });
    if (dialog.returnValue === 'discard' && clientReview.discard(false)) action();
  }, { once: true });
  dialog.showModal();
}
async function setupDrawing() {
  const { compositeEvidence } = await import(resolveMod('./canvas-render.mjs'));
  const { trackLiveMarkup } = await import(resolveMod('./live-view-match.mjs'));
  const { pinPosition } = await notebookEvidenceModule;
  visualMarkup = trackLiveMarkup(preview, screenshots, renderLiveDrafts);
  clientReview = createClientReview({ preview, getCanvas: () => canvasEditor, getRoute: currentNotebookRoute,
    getText: () => $('note').value, clearText: setDraftText, storage: localSnapshots,
    pendingChanged: () => { if (preview.isDirect()) renderLiveDrafts(); },
    draftChanged: refreshAiAction,
    trackView: visualMarkup.add,
    persistent: !state.temporary,
    saved: (note, operationId) => {
      if (note && operationId) visualMarkup?.linkNote(operationId, note.id);
      if (note && state && !state.notes.some(item => item.id === note.id)) render({ ...state, notes: [...state.notes, note] });
      void refreshState();
    },
    author: () => state.role === 'guest' ? identity() : 'Dev',
    label: () => state.temporary ? 'Note added to temporary notebook' : state.mode === 'solo' ? 'Note saved' : 'Note saved & shared',
    onUnavailable: showReviewUnavailable, notify: statusMessage, managed: () => !!state.notebookId,
    stopCapture: screenshots.stopCapture,
    capturePreview: captureReviewViewport,
    local: state.local,
    canShareTab: () => state.local && preview.isReady() && screenshots.canCapturePreview(),
    canRetryCapture: () => canRenderRoom() || preview.isReady() && (preview.canSnapshot() || screenshots.canCapturePreview()),
    composite: (image, canvas, legacy, managed, transparent, point) => compositeEvidence(image, canvas.view, canvas.shapes, canvas.pins, legacy, managed,
      (image || transparent) && new Set(canvas.ops?.map(op => op.id)), transparent, point),
    pinFor: pinPosition, send: sendReviewNote });
  if (!state.canvasEnabled) return;
  canvasModules ??= import(resolveMod('./canvas-editor.js'));
  const { createCanvasEditor } = await canvasModules;
  const guest = state.role === 'guest';
  canvasEditor = createCanvasEditor({ wrap: $('preview-wrap'), dock: $(guest ? 'client-drawing-tools' : 'owner-drawing-tools'),
    preview, getRoute: currentNotebookRoute, visualOffsets: visualMarkup.offsets,
    hideShape: shape => {
      const resolved = resolvedCanvasMarks.get(shape.id);
      return !shape.pending && !!resolved && resolved.version === (shape.review_version ?? shape.version) &&
        !resolved.notes.has(preview.shownNote());
    },
    primary: { browse: $(guest ? 'client-browse' : 'browse'), draw: $(guest ? 'client-mark' : 'marker'),
      text: $(guest ? 'client-text' : 'text-mode') },
    simpleOnPhone: state.role === 'guest',
    canEdit: () => !preview.capturedView() && clientReview.phase() !== 'COMMITTING_TO_BROWSE',
    getPins: () => state.notes.flatMap(note => {
      const pin = note.livePin || note.pin;
      return pin ? [{ ...pin, id: note.id, live: pinMatches.get(note.id)?.point }] : [];
    }),
    onChange: () => { preview.update(); clientReview.update(); }, browse: () => clientReview.browse(), begin: () => clientReview.begin(),
    onMarkStart: point => clientReview.prepareLocal(point),
    sendLaser: message => {
      if (socket?.readyState === WebSocket.OPEN && socket.bufferedAmount < 8192) socket.send(JSON.stringify(message));
    },
    load: async route => {
      if (!state.notebookId) return (await api(reviewApi + '/canvas?route=' + encodeURIComponent(route))).shapes;
      const response = await reviewFetch(root + '/api/notebooks/' + state.notebookId + '/canvas?route=' + encodeURIComponent(route),
        { headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw Error('Could not open the drawing layer.');
      return (await response.json()).shapes;
    } });
}
window.addEventListener('sitenote-cache-error', event => statusMessage('Snapshot cache: ' + event.detail));

const cloudConsent = createCloudConsent($('cloud-permission'), {
  getItem: key => sessionStorage.getItem(key),
  setItem: (key, value) => sessionStorage.setItem(key, value)
});

function canRenderRoom() {
  return !!state?.url && !state.local && (state.role === 'guest' ? state.guestCloudCapture : account?.cloudEnabled());
}

async function captureCloudViewport(viewport, kind) {
  const { width, height } = viewport;
  const guest = state.role === 'guest';
  const headers = { 'Content-Type': 'application/json', 'X-SiteNote-Cloud-Consent': '1' };
  const body = { url: state.url, width, height };
  if (guest) headers.Authorization = 'Bearer ' + key;
  else body.viewportOnly = true;
  statusMessage('Requesting Cloud Render…');
  const dialog = $('cloud-confirm');
  const image = dialog.querySelector('img');
  try {
    const path = guest ? '/api/rooms/' + state.roomId + '/capture' : '/api/capture';
    const response = await reviewFetch(root + path, { method: 'POST', headers,
      body: JSON.stringify(body), signal: AbortSignal.timeout(50000) });
    const result = await response.json();
    if (!response.ok) throw Error(result.message || 'HTTP ' + response.status);
    const { encodeCloudSnapshot } = await import(resolveMod('./snapshot-encoding.js'));
    const encoded = await encodeCloudSnapshot(image, result.screenshotBase64, viewport,
      kind === 'legacy' ? 'live-legacy' : 'live');
    image.src = encoded.url;
    await image.decode();
    if (terminated) throw Error('The review was closed before capture finished.');
    $('cloud-reason').textContent = 'This is a fresh render of the review URL. Check that it matches the marked view before attaching.';
    dialog.returnValue = '';
    dialog.showModal();
    await new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
    if (dialog.returnValue !== 'use') throw Error('Cloud Render image was not attached.');
    return { ...encoded, cloud: true };
  } catch (error) {
    throw Error('Cloud Render: ' + error.message);
  } finally { image.removeAttribute('src'); }
}

function captureBySource(viewport, { point, kind = 'legacy', retry = false, crop = false } = {}) {
  const readViewport = preview.isDirect() && !preview.clientView().scroll ? preview.viewport : undefined;
  const localCapture = (preferTab = retry) => selectReviewCapture({
    helper: state.local || preview.canSnapshot() ? async () => {
      const image = await preview.takeSnapshot({ point });
      if (image && screenshots.matches(image.width, image.height, viewport)) return image;
      image?.close?.();
      throw Error(image ? 'Preview size changed.' : 'Preview helper is unavailable.');
    } : null,
    tab: (!state.local || preferTab === 'tab') && preview.isReady() && screenshots.canCapturePreview() ? () => crop
      ? screenshots.capturePreview(preview.frame, viewport, kind)
      : screenshots.grabPreview(preview.frame, viewport, { readViewport }) : null,
    retry: preferTab,
    onHelperError: error => statusMessage(error.message)
  });
  if (!canRenderRoom()) return localCapture();
  const { roomId, url } = state;
  return cloudConsent.run(roomId, () => captureCloudViewport(viewport, kind), () => {
    renderPreviewStatus();
    return localCapture(true);
  }, {
    valid: () => !terminated && state?.roomId === roomId && state.url === url
  });
}

function captureWithTabFallback(viewport, kind = 'legacy') {
  return captureBySource(viewport, { kind, crop: true });
}

function captureReviewViewport(viewport, point, retry = false) {
  return captureBySource(viewport, { point, retry, kind: state.notebookId ? 'context' : 'legacy' });
}
window.addEventListener('keydown', event => {
  if (!clientReview || event.defaultPrevented || event.isComposing || event.altKey ||
      event.target.closest?.('input, textarea, select, [contenteditable], dialog[open]') || document.querySelector('dialog[open]')) return;
  if (event.key.toLowerCase() === 'i' && !canvasEditor?.usesTools() && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
    void clientReview.browse();
  }
  if (event.key.toLowerCase() === 'z' && (event.ctrlKey || event.metaKey) && !event.shiftKey && clientReview.legacyUndo()) {
    event.preventDefault();
  }
});
function restoreDraft() {
  draftKey = 'scopeshield.draft.' + state.draftId;
  if (state.temporary) { draftReady = true; persist(); return; }
  try {
    const saved = JSON.parse(sessionStorage.getItem(draftKey));
    if (saved) {
      if (state.role === 'guest' && saved.text?.trim() && Array.isArray(saved.annotations)) {
        saved.annotations.push({ type: 'text', id: newId(), text: saved.text.trim(), x: .5, y: .5 });
      } else if (state.role === 'owner') setDraftText(saved.text || '');
      pending = Object.fromEntries((saved.pending || []).map(([key, draft]) => {
        if (typeof draft.snapshot === 'string') {
          const { snapshot, image, operationId, ...note } = draft;
          return [key, note];
        }
        return [key, draft];
      }));
      preview.restoreDraft(saved);
      preview.restoreHiddenNotes(saved.hiddenNotes || []);
    }
  } catch {}
  draftReady = true;
  persist();
  renderLiveDrafts();
}
function setDraftText(value) {
  $('note').value = value;
}
$('note').addEventListener('input', () => {
  $('note-error').textContent = '';
  persist();
});

let notesOpener, clientSheet;
function syncClientSheet() {
  const panel = $('review-panel');
  const modal = !!clientSheet?.matches && !panel.hidden;
  // A desktop placement can still be active when rotation turns Notes into a sheet.
  if (modal && $('preview-wrap').querySelector('.repin-overlay')) return setNotesOpen(false);
  $('client-notes-backdrop').hidden = !modal;
  for (const element of document.querySelectorAll('#preview-wrap, #client-controls, .preview-toolbar, .preview-tools, .top, .skip-link, #packet-banner')) {
    if (element.inert !== modal) element.inert = modal;
  }
  document.body.classList.toggle('notes-modal', modal);
  if (modal) {
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    if (!panel.contains(document.activeElement) && !document.querySelector('dialog[open]')) $('close-notes').focus({ preventScroll: true });
  } else {
    panel.removeAttribute('role');
    panel.removeAttribute('aria-modal');
  }
}

function startNotesLayout() {
  clientSheet = matchMedia(state.role === 'owner' ? '(max-width: 800px)' :
    '(max-width: 479px), (max-width: 767px) and (orientation: portrait), (max-width: 920px) and (max-height: 500px) and (pointer: coarse)');
  if (clientSheet.addEventListener) clientSheet.addEventListener('change', syncClientSheet);
  else clientSheet.addListener(syncClientSheet);
  const viewport = window.visualViewport;
  if (!viewport) return;
  let lastKeyboard;
  function fitKeyboard() {
    const { height, offsetTop, scale } = viewport;
    const gap = document.documentElement.clientHeight - height;
    const keyboard = Math.abs(scale - 1) < .02 && gap > 120;
    const bottom = keyboard ? Math.round(Math.max(0, gap - offsetTop)) : 0;
    const top = keyboard ? Math.max(0, Math.round(offsetTop)) : 0;
    if (lastKeyboard?.keyboard === keyboard && lastKeyboard.bottom === bottom && lastKeyboard.top === top) return;
    lastKeyboard = { keyboard, bottom, top };
    document.body.classList.toggle('client-keyboard', keyboard);
    document.body.style.setProperty('--client-keyboard-bottom', bottom + 'px');
    document.body.style.setProperty('--client-keyboard-top', top + 'px');
  }
  viewport.addEventListener('resize', fitKeyboard);
  viewport.addEventListener('scroll', fitKeyboard);
  fitKeyboard();
}

function setNotesOpen(open, opener) {
  const panel = $('review-panel');
  if (open && panel.hidden) notesOpener = opener;
  panel.hidden = !open;
  $('review-draft-context').hidden = !open || state?.role !== 'guest' || !clientReview?.dirty();
  if (!open) $('identity-banner').hidden = true;
  if (open) { unreadReplies = false; $('client-notes').classList.remove('unread'); }
  $('toggle-notes').setAttribute('aria-expanded', String(open));
  $('client-notes').setAttribute('aria-expanded', String(open));
  if (clientSheet) syncClientSheet();
}
$('client-notes').onclick = $('toggle-notes').onclick = event => {
  const open = $('review-panel').hidden;
  setNotesOpen(open, event.currentTarget);
  if (open && !clientSheet?.matches) $('close-notes').focus({ preventScroll: true });
};
function closeNotes() {
  setNotesOpen(false);
  const addNote = $('quick-attach').hidden ? $('focus-note') : $('quick-attach');
  const fallback = state?.role === 'guest' ? $('client-notes') : previewFullscreen() ? addNote : $('toggle-notes');
  (notesOpener?.getClientRects().length ? notesOpener : fallback).focus({ preventScroll: true });
}
$('close-notes').onclick = $('client-notes-backdrop').onclick = closeNotes;
$('review-panel').addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.isComposing) {
    event.preventDefault();
    closeNotes();
  }
  if (event.key !== 'Tab' || !clientSheet?.matches) return;
  const controls = [...event.currentTarget.querySelectorAll('button, input, select, textarea, a[href], summary, [tabindex="0"]')]
    .filter(control => !control.disabled && control.getClientRects().length);
  const first = controls[0], last = controls.at(-1);
  if (event.shiftKey ? document.activeElement !== first : document.activeElement !== last) return;
  event.preventDefault();
  (event.shiftKey ? last : first)?.focus();
});
$('focus-note').onclick = event => {
  if (preview.capturedView()) return statusMessage('Choose Browse before starting another note.');
  if (state?.notebookId) preview.setMode('text', true);
  setNotesOpen(true, event.currentTarget);
  $('note').focus();
};
function startNote(opener) {
  if (state?.role === 'guest') return;
  if (preview.capturedView()) return statusMessage('Choose Browse before starting another note.');
  if (!clientReview?.dirty()) {
    const message = 'Describe the change before sending the note.';
    if (opener === $('quick-attach')) {
      $('text-mode').click();
      return statusMessage(message);
    }
    return fieldError('note', message, 'note-error');
  }
  $('note-error').textContent = '';
  const sendToAi = opener === $('send-note-to-ai');
  setNotesOpen(false);
  return clientReview.browse({ sendToAi, keepView: true });
}
$('quick-attach').onclick = () => startNote($('quick-attach'));
$('attach-note-image').onclick = () => {
  const options = $('client-batch-options');
  options.open = false;
  void openAction('add', null, options.querySelector('summary'));
};
$('send-note-to-ai').onclick = event => {
  if (clientReview?.dirty()) return startNote(event.currentTarget);
  if (preview.hasDraft()) {
    return statusMessage('Bring your draft marks into view before sending them.');
  }
  const latest = state.notes.findLast(note => note.status === 'open');
  if (latest) return queueAiNote(latest, event.currentTarget);
  statusMessage('Mark the preview or add a note to send.');
};
$('note-form').onsubmit = event => {
  event.preventDefault();
  startNote($('review-note'));
};

function previewFullscreen() {
  return document.body.classList.contains('preview-fullscreen');
}
let switchingFullscreen = false, nativeFullscreen = false;
function showPreviewFullscreen(active) {
  if (previewFullscreen() === active) return;
  const focus = document.activeElement;
  document.body.classList.toggle('preview-fullscreen', active);
  $('exit-fullscreen').hidden = !active;
  if (active) {
    setNotesOpen(false);
    if (focus?.closest('.preview-toolbar, .review-panel, .top')) $('browse').focus({ preventScroll: true });
  } else if (focus === $('exit-fullscreen')) $('enter-fullscreen').focus({ preventScroll: true });
}
function togglePreviewFullscreen() {
  if (state?.role === 'guest' || switchingFullscreen || $('workspace').hidden || document.querySelector('dialog[open]')) return;
  return guardViewChange(switchPreviewFullscreen);
}
async function switchPreviewFullscreen() {
  if (state?.role === 'guest' || switchingFullscreen || $('workspace').hidden || document.querySelector('dialog[open]')) return;
  switchingFullscreen = true;
  try {
    if (previewFullscreen()) {
      if (nativeFullscreen && document.fullscreenElement) await document.exitFullscreen();
      showPreviewFullscreen(false);
    } else {
      if (document.fullscreenEnabled) {
        try {
          await document.documentElement.requestFullscreen();
          nativeFullscreen = document.fullscreenElement === document.documentElement;
        } catch { nativeFullscreen = false; }
      }
      showPreviewFullscreen(true);
    }
  } finally { switchingFullscreen = false; }
}
document.addEventListener('fullscreenchange', () => {
  if (nativeFullscreen && document.fullscreenElement !== document.documentElement) {
    nativeFullscreen = false;
    showPreviewFullscreen(false);
  }
});
$('enter-fullscreen').onclick = $('exit-fullscreen').onclick = togglePreviewFullscreen;
let firstF = 0, fPresses = 0;
window.addEventListener('blur', () => { fPresses = 0; });
window.addEventListener('keydown', event => {
  if (state?.role === 'guest' || $('workspace').hidden || event.defaultPrevented || event.isComposing ||
      event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
      document.querySelector('dialog[open]') || event.target.closest?.('input, textarea, select, [contenteditable], [role="textbox"]')) {
    fPresses = 0;
    return;
  }
  if (event.key === 'Escape' && previewFullscreen()) {
    event.preventDefault();
    togglePreviewFullscreen();
  }
  if (event.key.toLowerCase() !== 'f') { fPresses = 0; return; }
  if (event.repeat) return;
  if (!fPresses || event.timeStamp - firstF > 900) { firstF = event.timeStamp; fPresses = 0; }
  if (++fPresses === 3) {
    fPresses = 0;
    event.preventDefault();
    togglePreviewFullscreen();
  }
});

async function copy(input, success, status) {
  try {
    await navigator.clipboard.writeText(input.value);
    status.textContent = success;
  } catch {
    input.focus();
    input.select();
    status.textContent = 'Press Ctrl+C or Command+C to copy the selected text.';
  }
}
async function queueAiNote(note, button) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    const result = await api(reviewApi + '/notes/' + encodeURIComponent(note.id) + '/ai', { operationId: newId() });
    statusMessage(aiDeliveryMessage(result));
    refreshState();
  } catch (error) { statusMessage(error.message); }
  finally { button.disabled = false; }
}
async function deleteNote(note, button) {
  if ((state.role === 'guest' || ownerSettings.confirmDeleteNote) && !confirm('Delete this note, its activity history, and its snapshots?')) return;
  button.disabled = true;
  try {
    await api(reviewApi + '/notes/' + encodeURIComponent(note.id), { version: note.version }, 'DELETE');
    const images = [note.before, ...note.history.map(event => event.snapshot)].filter(Boolean);
    const storage = await localSnapshots.catch(() => undefined);
    if (storage) await Promise.allSettled(images.flatMap(image => [
      storage.deleteSnapshot(image.id), storage.deleteSnapshot(state.roomId + '/' + image.id)
    ]));
    if (preview.shownNote() === 'note:' + note.id) preview.showNote(undefined);
    statusMessage('Note deleted.');
    await refreshState();
  } catch (error) {
    statusMessage(error.message);
    if (error.status === 409) refreshState();
  } finally { button.disabled = false; }
}
function aiDeliveryMessage({ delivery }) {
  if (delivery === 'accepted') return 'OpenCode accepted the handoff.';
  if (delivery === 'unavailable') return 'OpenCode unavailable. Note saved in AI inbox.';
  return 'Note ready in AI inbox.';
}
let changingClientAccess = false, pendingClientAccess, clientAccessTimer;
function renderClientAccess() {
  const expired = state.guestExpiresAt && Date.now() >= state.guestExpiresAt;
  const active = !!state.guest && !expired;
  $('copy-update').hidden = !active;
  $('client-access-description').textContent = active ? 'Anyone with this client link can add feedback and approve fixes.' :
    expired ? 'This client link has expired. Create a new link to restore access.' :
      'Client access is off. Create a new link when you’re ready to invite a client again.';
  if (active && state.guestExpiresAt) $('client-access-description').textContent +=
    ' Expires ' + new Date(state.guestExpiresAt).toLocaleString() + '.';
  if (state.notebookId && active && state.guestExpiresAt) {
    void notebookModules.then(({ linkTime }) => {
      if ($('share-link').value && state.guestExpiresAt > Date.now()) $('client-access-description').append(' ' + linkTime(state.guestExpiresAt) + ' left.');
    });
  }
  $('share-link').value = active ? location.origin + '/r/' + state.guest : '';
  $('fix-review-link').value = active ? $('share-link').value + '?review=fixes' : '';
  for (const id of ['client-link-fields', 'fix-review-link-fields', 'copy-link', 'end-client-access']) $(id).hidden = !active;
  $('new-client-link').hidden = active;
  $('invite-expiry-field').hidden = active || !!state.notebookId;
  $('new-client-link').textContent = state.notebookId ? 'Generate new 7-day link' : 'Create new client link';
  $('extend-client-link').hidden = !state.notebookId || !state.guest;
  $('extend-client-link').textContent = expired ? 'Reactivate previous link (+7d)' : 'Extend +7 days';
  $('regenerate-client-link').hidden = !state.notebookId || !active;
  $('widget-setup').hidden = !(active && state.widgetId);
  if (!$('widget-setup').hidden) {
    const launch = new URL(state.url);
    const invite = new URLSearchParams({ sitenote: state.guest });
    if (launch.hash) invite.set('route', launch.hash.slice(1));
    launch.hash = invite.toString();
    $('widget-link').value = launch.href;
    $('widget-tag').value = '<script src="' + location.origin + '/sitenote-widget.js" data-review="' + state.widgetId + '" data-preview-capture></' + 'script>';
  } else {
    $('widget-link').value = '';
    $('widget-tag').value = '';
  }
  $('confirm-client-access').hidden = true;
  $('client-access-actions').hidden = false;
  clearTimeout(clientAccessTimer);
  if (active && state.guestExpiresAt && $('share-dialog').open) {
    clientAccessTimer = setTimeout(renderClientAccess, Math.min(3600000, state.guestExpiresAt - Date.now()));
  }
}
async function promoteTemporaryNotebook(createClientLink) {
  if (clientReview?.dirty() || clientReview?.phase() === 'COMMITTING_TO_BROWSE' || clientReview?.pendingNotes().length) {
    statusMessage('Finish your draft and wait for all notes to sync before saving this notebook.');
    return;
  }
  if (signedOut()) { account.startSignIn(location.pathname, createClientLink ? 'share' : 'save'); return; }
  const share = $('share'), save = $('save-temporary-notebook');
  if (share.disabled || save.disabled) return;
  share.disabled = save.disabled = true;
  try {
    const library = await notebookInitialization;
    const result = await library.request('/api/notebooks/import', { owner: key, clientReview: createClientLink });
    location.replace(location.pathname + (createClientLink && result.guest ? '?invite=1' : ''));
  } catch (error) {
    statusMessage(error.message);
  } finally { share.disabled = save.disabled = false; }
}

$('save-temporary-notebook').onclick = () => void promoteTemporaryNotebook(false);
$('share').onclick = () => {
  if (state.temporary) { void promoteTemporaryNotebook(true); return; }
  $('share-dialog').showModal();
  renderClientAccess();
  $('share-hint').textContent = state.guest && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname) ?
    'This localhost link works on this computer. Use a hosted HTTPS notebook to invite someone remotely.' : '';
};
$('share-dialog').addEventListener('close', () => clearTimeout(clientAccessTimer));
$('compare-dialog').addEventListener('click', event => { if (event.target === $('compare-dialog')) $('compare-dialog').close(); });
$('copy-update').onclick = async () => {
  const message = formatReviewUpdate(state, location.origin);
  try { await navigator.clipboard.writeText(message); $('copy-update').textContent = 'Copied'; setTimeout(() => { $('copy-update').textContent = 'Copy review update'; }, 2000); } catch { changeText($('share-hint'), 'Could not copy the update. You can still select and copy the client link.'); }
};
$('copy-link').onclick = () => copy($('share-link'), 'Copied. Share this link privately.', $('share-hint'));
$('copy-fix-review-link').onclick = () => copy($('fix-review-link'), 'Review fixes link copied. Share it privately.', $('share-hint'));
$('copy-widget-link').onclick = () => copy($('widget-link'), 'Copied widget link. Share it privately.', $('share-hint'));
function confirmClientAccess(action) {
  pendingClientAccess = action;
  const regenerate = action === 'regenerate';
  $('end-client-copy').textContent = regenerate
    ? 'Generating a new link will immediately disconnect and invalidate the current client link. Existing notes and screenshots will be kept.'
    : 'This closes every client tab’s access and invalidates the current link. Saved notes stay in this notebook.';
  $('confirm-end-client').textContent = regenerate ? 'Regenerate link now' : 'End access now';
  $('cancel-end-client').textContent = regenerate ? 'Cancel' : 'Keep access';
  $('client-access-actions').hidden = true;
  $('client-link-fields').hidden = $('fix-review-link-fields').hidden = true;
  $('confirm-client-access').hidden = false;
  $('cancel-end-client').focus();
}
$('end-client-access').onclick = () => confirmClientAccess('end');
$('regenerate-client-link').onclick = () => confirmClientAccess('regenerate');
$('cancel-end-client').onclick = () => {
  const opener = pendingClientAccess === 'regenerate' ? 'regenerate-client-link' : 'end-client-access';
  renderClientAccess();
  $(opener).focus();
};
async function changeClientAccess(action, button) {
  if (changingClientAccess) return;
  changingClientAccess = button.disabled = true;
  try {
    const expiry = $('invite-expiry').value;
    const result = await api(reviewApi + '/client-access', { action, guest: state.guest,
      expiresInDays: action === 'invite' && expiry ? Number(expiry) : undefined });
    state.guest = result.guest;
    state.guestExpiresAt = result.guestExpiresAt;
    renderClientAccess();
    changeText($('share-hint'), action === 'extend' ? 'Client link extended.' : result.guest ? 'New client link ready.' : 'Client access ended.');
    notebooks?.changed(state.notebookId);
    (result.guest ? $('copy-link') : $('new-client-link')).focus();
  } catch (error) {
    if (error.code === 'SIGN_IN_REQUIRED' && signedOut()) { account.startSignIn(location.pathname); return; }
    changeText($('share-hint'), error.message);
  } finally {
    changingClientAccess = button.disabled = false;
    refreshState();
  }
}
$('extend-client-link').onclick = event => changeClientAccess('extend', event.currentTarget);
$('confirm-end-client').onclick = event => changeClientAccess(pendingClientAccess, event.currentTarget);
$('new-client-link').onclick = event => changeClientAccess('invite', event.currentTarget);
function updateCommand(event) {
  if (!bridgeCommand) {
    void notebookNormalization.then(() => updateCommand(event));
    return;
  }
  const fileMode = state.source ? state.source === 'file' : $('bridge-source').querySelector('input:checked').value === 'file';
  $('bridge-title').textContent = fileMode ? 'Connect your file or folder' : 'Connect your localhost server';
  $('bridge-port-fields').hidden = fileMode;
  $('bridge-file-fields').hidden = !fileMode;
  const mode = $('bridge-file-kind').value;
  const picker = mode === '--pick';
  $('bridge-path-fields').hidden = picker;
  $('bridge-path-label').textContent = mode === '--dir' ? 'Folder path' : 'File path';
  const port = $('bridge-port').valueAsNumber;
  const pathField = $('bridge-path');
  const filePath = normalizeBridgePath(pathField.value);
  if (event?.currentTarget === pathField && (['insertFromPaste', 'insertFromDrop'].includes(event.inputType) || event.type === 'change') &&
      pathField.value !== filePath) pathField.value = filePath;
  const valid = fileMode ? picker || !!filePath : Number.isInteger(port) && port >= 1 && port <= 65535;
  // Keep path text out of shell syntax on Windows, macOS, and Linux.
  const encoded = fileMode && !picker ? btoa(Array.from(new TextEncoder().encode(filePath), byte => String.fromCharCode(byte)).join('')) : '';
  const background = !fileMode && $('bridge-background').checked;
  const source = fileMode ? mode : background ? '--background ' + port : port;
  $('command').value = valid ? bridgeCommand(source, key, location.origin, encoded) : '';
  $('copy-command').disabled = !valid;
  $('setup-hint').textContent = valid ? (background
    ? 'Run this private command once. It prints the process ID when connected. Stop that process to disconnect.'
    : 'Keep the terminal open during review. This command contains your developer key. Keep it private.') :
    fileMode ? `Enter a ${mode === '--dir' ? 'folder' : 'file'} path from the terminal’s working directory, or use an absolute path.` : 'Enter a port between 1 and 65535.';
}
$('bridge-source').onchange = $('bridge-file-kind').onchange = updateCommand;
$('bridge-path').oninput = $('bridge-path').onchange = updateCommand;
$('bridge-port').oninput = () => {
  updateCommand();
  if (!$('copy-command').disabled) {
    try { sessionStorage.setItem('scopeshield.port.' + state.draftId, $('bridge-port').value); } catch {}
  }
};
$('bridge-background').onchange = updateCommand;
$('copy-command').onclick = () => copy($('command'), 'Command copied. Run it in your terminal.', $('setup-hint'));
$('copy-mcp-config').onclick = () => copy($('mcp-config'), 'Config copied. Keep it private.', $('mcp-config-status'));

function updateMcpConfig() {
  const devKey = notebooks?.key();
  $('mcp-workspace').hidden = !devKey;
  if (devKey) {
    const env = { SITENOTE_API_URL: location.origin, SITENOTE_DEV_KEY: devKey };
    if ($('mcp-scope').value === 'pinned') env.SITENOTE_NOTEBOOK_ID = state.notebookId;
    const args = ['/path/to/sitenote-mcp.cjs'];
    $('mcp-config').value = $('mcp-format').value === 'json'
      ? JSON.stringify({ mcpServers: { sitenote: { command: 'node', args, env } } }, null, 2)
      : '[mcp_servers.sitenote]\ncommand = "node"\nargs = ' + JSON.stringify(args) + '\n\n[mcp_servers.sitenote.env]\n' +
        Object.entries(env).map(([name, value]) => name + ' = ' + JSON.stringify(value)).join('\n');
    return;
  }
  const endpoint = new URL('/mcp', location.origin);
  endpoint.searchParams.set('token', key);
  const url = endpoint.href;
  $('mcp-config').value = $('mcp-format').value === 'json' ?
    JSON.stringify({ mcpServers: { sitenote: { url } } }, null, 2) :
    '[mcp_servers.sitenote]\nurl = ' + JSON.stringify(url);
}
$('mcp-format').onchange = updateMcpConfig;
$('mcp-scope').onchange = updateMcpConfig;
$('mcp-connection').onclick = () => {
  $('owner-settings-open').click();
  $('mcp-setup').open = true;
  $('mcp-setup').scrollIntoView({ block: 'nearest' });
};

const packetPath = root + reviewApi + '/packet';
let packetBlob, packetRequest, offeredPacket, pendingPacket;

function packetPreference() { return 'sitenote.autoPacket.' + state.draftId; }
$('auto-packet').onchange = event => {
  if (!state) return;
  try { localStorage.setItem(packetPreference(), String(event.target.checked)); } catch {}
};
window.addEventListener('storage', event => {
  if (state?.role === 'owner' && event.key === packetPreference()) $('auto-packet').checked = event.newValue !== 'false';
});

function dismissPacket() {
  $('packet-banner').hidden = true;
  $('settings-packet-link').hidden = true;
  $('settings-packet-link').removeAttribute('href');
  if (packetBlob) URL.revokeObjectURL(packetBlob);
  packetBlob = undefined;
}
$('packet-dismiss').onclick = dismissPacket;

async function downloadPacket(version) {
  if (version && (!/^[0-9a-f]{64}$/.test(version) || offeredPacket === version)) return;
  if (!state || packetRequest) { if (version) pendingPacket = version; return; }
  if (version && (state.mode === 'solo' || !$('auto-packet').checked)) return;
  if (version) offeredPacket = version;
  packetRequest = true;
  const button = $('download-packet');
  button.disabled = true;
  const retry = $('packet-retry');
  if (!version) changeText($('settings-data-status'), 'Preparing feedback packet…');
  try {
    const response = await reviewFetch(packetPath + (version ? '?version=' + version : ''), { signal: AbortSignal.timeout(90000) });
    if (response.status === 204) {
      if (!version) changeText($('settings-data-status'), 'No feedback packet is available yet.');
      return;
    }
    if (response.status === 404) throw Error('This SiteNote server does not have packet export.');
    if (!response.ok || response.headers.get('Content-Type') !== 'application/zip') throw Error();
    const blob = await response.blob();
    dismissPacket();
    packetBlob = URL.createObjectURL(blob);
    retry.href = packetBlob;
    retry.download = /filename="?(sitenote-feedback(?:-[0-9a-f]{10})?\.zip)"?/.exec(response.headers.get('Content-Disposition'))?.[1] || 'sitenote-feedback.zip';
    retry.onclick = null;
    changeText($('packet-message'), 'Feedback packet ready. If the download didn’t start, use the button below.');
    $('packet-banner').hidden = false;
    if (!version) {
      const link = $('settings-packet-link');
      link.href = packetBlob;
      link.download = retry.download;
      link.hidden = false;
      changeText($('settings-data-status'), 'Feedback packet ready.');
    }
    if (!version || $('auto-packet').checked) retry.click();
  } catch (error) {
    dismissPacket();
    retry.href = '#download-packet';
    retry.removeAttribute('download');
    retry.onclick = event => { event.preventDefault(); downloadPacket(); };
    const message = error.message || 'The feedback packet could not be downloaded. Try again.';
    changeText($('packet-message'), message);
    if (!version) changeText($('settings-data-status'), message);
    $('packet-banner').hidden = false;
  } finally {
    packetRequest = false;
    button.disabled = false;
    startPendingPacket();
  }
}
$('download-packet').onclick = () => downloadPacket();

function startPendingPacket() {
  const next = pendingPacket;
  pendingPacket = undefined;
  if (next) downloadPacket(next);
}
$('open-setup').onclick = () => {
  $('owner-settings-open').click();
  document.querySelector('[data-settings-section="preview"]').click();
  $('bridge-box').open = true;
  $('bridge-box').querySelector('summary').focus();
};

function renderPreviewStatus() {
  const available = !!state?.url && !$('preview').hidden;
  const localIssue = preview.error();
  changeText($('preview-status'), !available ? (state?.local ? 'Bridge offline' : 'Preview unavailable') :
    localIssue ? 'Local site unavailable' : !preview.isReady() ? 'Opening preview…' : state.local ? 'Bridge connected' : 'Live URL preview');
  $('preview-dot').dataset.online = String(available && preview.isReady() && !localIssue);
  $('send-snapshot-hint').hidden = !available || !state.local;
  $('local-preview-hint').hidden = !state?.local;
  $('direct-preview-hint').hidden = !available || state.local;
  const live = available && !state.local;
  const ready = live && preview.isReady() && !localIssue;
  const directCapture = ready && preview.canSnapshot();
  const tabCapture = ready && screenshots.canCapturePreview();
  const cloud = live && canRenderRoom() && !cloudConsent.declined(state.roomId);
  const manualLocal = available && state.local && !preview.canSnapshot() && !screenshots.canCapturePreview();
  const captureStatus = cloud ? 'Snapshots use Cloud Render' : manualLocal ? 'Add a screenshot if capture is unavailable' :
    ready && !directCapture ? (tabCapture ? 'Snapshots need tab sharing' : 'Add a screenshot to attach a page image') : '';
  for (const id of ['preview-capture-status', 'client-capture-status']) {
    const status = $(id);
    status.hidden = !captureStatus;
    changeText(status, captureStatus);
  }
  $('live-capture-hint').hidden = !live;
  changeText($('live-capture-hint'),
    cloud ? 'Check the Cloud Render image before attaching it to a note.' :
      !ready ? 'Opening the preview…' : directCapture ?
      'Page capture is connected. Share a note to save a snapshot of this view.' : tabCapture ?
        'Share this tab to capture the marked view.' :
        'This browser cannot take a page snapshot of this Live URL. Add a screenshot to share the marked view.');
  if ($('owner-settings-dialog').open) updateSettingsContext();
  if ($('action-dialog').open) syncActionCapture();
  if (clientReview?.phase() === 'MARKUP_DIRTY') clientReview.update();
}


function applyOwnerSettings() {
  const workspace = $('workspace');
  workspace.dataset.aiTools = ownerSettings.aiToolsEnabled ? 'on' : 'off';
  $('mcp-setup').hidden = !ownerSettings.aiToolsEnabled || !ownerSettings.showMcpControls;
  workspace.dataset.aiStatus = ownerSettings.aiToolsEnabled && ownerSettings.showAiDeliveryStatus ? 'on' : 'off';
  workspace.dataset.compactCards = ownerSettings.compactCards ? 'on' : 'off';
  for (const input of document.querySelectorAll('[data-owner-setting]')) {
    input.checked = ownerSettings[input.dataset.ownerSetting];
    input.disabled = !ownerSettings.aiToolsEnabled && ['showMcpControls', 'showAiDeliveryStatus'].includes(input.dataset.ownerSetting);
  }
  for (const button of document.querySelectorAll('[data-settings-preset]')) {
    const preset = OWNER_PRESETS[button.dataset.settingsPreset];
    button.setAttribute('aria-pressed', String(Object.keys(preset).every(key => ownerSettings[key] === preset[key])));
  }
  if (state?.role === 'owner') $('review-context').textContent = state.mode === 'solo' && ownerSettings.aiToolsEnabled ?
    'Use Send to AI to hand off a note, then verify fixes here when they’re ready.' :
    state.mode === 'solo' ? 'Review notes and verify fixes here.' : 'Respond to feedback and send fixes for approval.';
}
function updateSettingsContext() {
  if (state?.role !== 'owner') return;
  $('settings-version').hidden = !state.siteNoteVersion;
  changeText($('settings-version'), state.siteNoteVersion ? 'SiteNote v' + state.siteNoteVersion : '');
  const shared = state.mode !== 'solo';
  if (shared) renderClientAccess();
  $('settings-session-mode').textContent = shared ? 'Zephyr' : 'Slate';
  $('settings-storage-usage').hidden = !state.notebookId;
  $('settings-storage-usage').textContent = state.notebookId ? 'Shared screenshot storage ' +
    new Intl.NumberFormat(undefined, { maximumFractionDigits: 1, style: 'unit', unit: 'megabyte' }).format(state.storageBytes / 1000000) : '';
  $('settings-share-fields').hidden = !shared || !$('share-link').value;
  $('settings-share-link').value = shared ? $('share-link').value : '';
  $('settings-access').hidden = !shared;
  $('settings-access-status').textContent = shared ? $('client-access-description').textContent : 'Slate notebooks are private.';
  $('settings-preview-status').textContent = $('preview-status').textContent;
  $('settings-preview-target').textContent = state.local
    ? (state.source === 'file' ? 'File / folder' : state.source === 'local' ? 'Localhost' : 'Local preview')
    : (state.url || 'No preview target');
  $('settings-widget').hidden = !shared || state.local || !$('widget-tag').value;
}
$('owner-settings-open').onclick = () => {
  if (state?.role !== 'owner' || reviewRoute?.[1] !== 'owner') return;
  applyOwnerSettings();
  updateSettingsContext();
  $('owner-settings-dialog').showModal();
};
$('owner-settings-close').onclick = () => $('owner-settings-dialog').close();
$('owner-settings-dialog').addEventListener('click', event => {
  if (event.target === event.currentTarget) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) event.currentTarget.close();
  }
});
for (const button of document.querySelectorAll('[data-settings-section]')) button.onclick = () => {
  for (const item of document.querySelectorAll('[data-settings-section]')) {
    if (item === button) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
  }
  for (const panel of document.querySelectorAll('[data-settings-panel]')) panel.hidden = panel.dataset.settingsPanel !== button.dataset.settingsSection;
};
for (const input of document.querySelectorAll('[data-owner-setting]')) input.onchange = () => {
  ownerSettings = saveOwnerSettings(ownerSettingsStorage, { ...ownerSettings, [input.dataset.ownerSetting]: input.checked });
  applyOwnerSettings();
};
for (const button of document.querySelectorAll('[data-settings-preset]')) button.onclick = () => {
  const preset = applyOwnerPreset(ownerSettingsStorage, button.dataset.settingsPreset);
  ownerSettings = { ...ownerSettings, aiToolsEnabled: preset.aiToolsEnabled, showMcpControls: preset.showMcpControls, showAiDeliveryStatus: preset.showAiDeliveryStatus };
  applyOwnerSettings();
};
$('settings-reset').onclick = () => {
  ownerSettings = resetOwnerSettings(ownerSettingsStorage);
  applyOwnerSettings();
  $('settings-data-status').textContent = 'Settings restored to defaults.';
};
$('settings-copy-link').onclick = () => copy($('settings-share-link'), 'Copied. Share this link privately.', $('settings-access-status'));
$('settings-access').onclick = () => { $('owner-settings-dialog').close(); $('share').click(); };
$('settings-widget').onclick = () => copy($('widget-tag'), 'Widget snippet copied.', $('settings-data-status'));
$('settings-clear-cache').onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const count = await (await localSnapshots).clearRoomSnapshots(state.roomId);
    $('settings-data-status').textContent = count ? `Cleared ${count} cached snapshots` : 'No local snapshots to clear';
  } catch { $('settings-data-status').textContent = 'Could not clear the local snapshot cache.'; }
  finally { button.disabled = false; }
};
window.addEventListener('storage', event => {
  if (event.key === 'sitenote.ownerSettings.v1' && state?.role === 'owner') {
    ownerSettings = loadOwnerSettings(ownerSettingsStorage);
    applyOwnerSettings();
  }
});

let cloud, sourceRevision = 0;
async function openPreview(url, local) {
  const revision = ++sourceRevision;
  cloud?.stop();
  cloud = undefined;
  if (!url || local || !account?.cloudEnabled()) return preview.setSource(url, local);
  try {
    const { createCloud } = await import(resolveMod('./cloud.js'));
    if (revision !== sourceRevision) return;
    cloud = createCloud({
      url, room: state.roomId, managed: !!state.notebookId, guardViewChange,
      request: reviewFetch, root, notify: statusMessage, cloudConsent,
      notes: () => state.notes,
      source: show => preview.setSource(show ? url : '', false),
      async save(body) {
        const { note } = await sendReviewNote(body, () => {});
        if (revision === sourceRevision && !state.notes.some(item => item.id === note.id)) {
          render({ ...state, notes: [...state.notes, note] });
        }
      }
    });
  } catch {
    if (revision === sourceRevision) preview.setSource(url, false);
  }
}

function render(next) {
  const previous = state;
  state = next;
  resolvedCanvasMarks = new Map();
  for (const note of state.notes) {
    if (note.status !== 'approved' && note.status !== 'fixed') continue;
    for (const { id, version } of note.canvasMarks || []) {
      const mark = resolvedCanvasMarks.get(id);
      if (!mark || version > mark.version) resolvedCanvasMarks.set(id, { version, notes: new Set(['note:' + note.id]) });
      else if (version === mark.version) mark.notes.add('note:' + note.id);
    }
  }
  // An open note can share a drawing with a resolved note.
  for (const note of state.notes) {
    if (note.status === 'approved' || note.status === 'fixed') continue;
    for (const { id } of note.canvasMarks || []) resolvedCanvasMarks.delete(id);
  }
  if (previous && state.role === 'guest') {
    const changed = state.notes.filter(note => (note.replies || []).some(reply => reply.role === 'owner' && !(previous.notes.find(item => item.id === note.id)?.replies || []).some(old => old.id === reply.id)));
    if (changed.length) {
      if ($('review-panel').hidden) { unreadReplies = true; $('client-notes').classList.add('unread'); }
      requestAnimationFrame(() => changed.forEach(note => { const card = [...$('notes').querySelectorAll('.note-card')].find(item => item.dataset.id === note.id); card?.classList.add('pulse'); }));
    }
  }
  $('client-presence').hidden = state.role !== 'owner' || state.mode === 'solo';
  $('client-presence').textContent = state.guestOnline ? 'Client online' : 'Client offline';
  $('client-presence').classList.toggle('online', !!state.guestOnline);
  const shown = preview.shownNote();
  if (shown && !state.notes.some(note => 'note:' + note.id === shown &&
      previous?.notes.some(item => item.id === note.id && item.status === note.status))) preview.showNote(undefined);
  $('project-title').textContent = state.name;
  $('project-title').title = state.name;
  $('role-label').textContent = state.mode === 'solo' ? 'Slate' : 'Zephyr · ' + roleName(state.role);
  $('project').hidden = false;
  $('share').hidden = state.role !== 'owner' || (state.mode === 'solo' && !state.temporary);
  $('share').lastChild.textContent = state.temporary ? (signedOut() ? 'Sign in for a client link' : 'Create client link') : 'Invite client';
  $('temporary-review-note').hidden = !state.temporary;
  if (state.temporary) {
    const deadline = state.temporaryExpiresAt;
    changeText($('temporary-expiry'), deadline
      ? 'Expires at ' + new Date(deadline).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : 'Expires one hour after creation');
  }
  $('save-temporary-notebook').textContent = signedOut() ? 'Sign in to save' : 'Save notebook';
  $('owner-settings-open').hidden = state.role !== 'owner' || reviewRoute?.[1] !== 'owner';
  if (state.role === 'owner') {
    if (state.notebookId) notebooks?.setActive(state.notebookId);
    else void notebooks?.rememberLocal(state);
  }
  $('folder-resume').hidden = !(state.role === 'owner' && state.notebookId && state.source === 'file' && (!state.url || folderPermissionNeeded));
  if (state.role === 'owner' && state.notebookId && state.source === 'file' && folderNotebook !== state.notebookId) {
    folderNotebook = state.notebookId;
    void localSnapshots.then(async storage => {
      folderHandle = await storage.notebookMeta('folder:' + folderNotebook);
      if (await folderHandle?.queryPermission({ mode: 'read' }) !== 'granted' && folderHandle) {
        folderPermissionNeeded = true;
        $('folder-resume-text').textContent = 'Re-grant folder access to resume live preview';
        $('reconnect-folder').textContent = 'Re-grant folder access';
        $('folder-resume').hidden = false;
      }
    }).catch(() => {});
  }
  $('history-filter-field').hidden = !state.notebookId;
  if (state.role === 'owner') applyOwnerSettings();
  if (state.role === 'owner' && (previous?.guest !== state.guest ||
      previous?.guestExpiresAt !== state.guestExpiresAt) && $('share-dialog').open) renderClientAccess();
  document.title = state.name + ' · SiteNote';
  if (!previous) {
    const developer = state.role === 'owner';
    startNotesLayout();
    if (!developer) {
      document.body.classList.add('client-review');
      renderIdentity();
      document.querySelector('meta[name="viewport"]').content += ', viewport-fit=cover';
      preview.enableClient();
    }
    refreshAiAction();
    if (developer && state.notebookId) {
      for (const [id, label] of [['send-note-to-ai', 'Browse & send to AI'], ['quick-attach', 'Browse & share'], ['review-note', 'Browse & share']]) {
        const button = $(id);
        const text = [...button.childNodes].find(child => child.nodeType === Node.TEXT_NODE && child.textContent.trim());
        if (text) text.textContent = label;
      }
    }
    $('auto-packet-control').hidden = !developer || state.mode === 'solo';
    if (developer) {
      $('download-mcp-launcher').href = root + reviewApi + '/mcp-launcher';
      $('download-mcp-launcher').onclick = async event => {
        if (!account?.signedIn()) return;
        event.preventDefault();
        try {
          const response = await reviewFetch(event.currentTarget.href, { signal: AbortSignal.timeout(10000) });
          if (!response.ok) throw Error('Could not download the MCP launcher.');
          const objectUrl = URL.createObjectURL(await response.blob());
          const link = document.createElement('a');
          link.href = objectUrl;
          link.download = 'sitenote-mcp.cjs';
          link.click();
          setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
        } catch (error) { statusMessage(error.message); }
      };
      updateMcpConfig();
      try { $('auto-packet').checked = localStorage.getItem(packetPreference()) !== 'false'; } catch {}
      startPendingPacket();
    }
    if (!developer) $('review-context').textContent = 'Shared feedback and fixes appear here.';
  }
  if (!previous || previous.source !== state.source || previous.port !== state.port || previous.local !== state.local) {
    $('bridge-box').hidden = !(state.local && state.role === 'owner');
    if (!$('bridge-box').hidden) {
      // Older rooms could use either bridge mode without recording the selection.
      $('bridge-source').hidden = !!state.source;
      let lastPort;
      try { lastPort = sessionStorage.getItem('scopeshield.port.' + state.draftId); } catch {}
      $('bridge-port').value = (previous?.port === state.port && lastPort) || state.port || lastPort || 8000;
      updateCommand();
    }
  }
  if (state.notebookId && !evidenceReady) {
    const notebookId = state.notebookId;
    evidenceReady = notebookEvidenceModule.then(({ notebookEvidence }) => {
      if (terminated) return;
      evidenceSync = notebookEvidence({ notebookId, credential: key, request: reviewFetch, update: refreshState, message: (text, retry) => {
        $('asset-sync-status').textContent = text;
        $('asset-sync').hidden = !text || terminated;
        $('asset-sync-retry').hidden = !retry;
        clientReview?.evidencePending(!!text);
      } });
      return evidenceSync;
    });
  }
  let url = '';
  try {
    if (state.local || (new URL(state.url).protocol === 'https:' && new URL(state.url).origin !== location.origin)) url = state.url;
  } catch {}
  if (!previous || previous.url !== state.url || previous.local !== state.local) {
    $('preview-empty').hidden = !!url;
    $('preview-empty-title').textContent = state.local ? 'Local preview is offline' : 'Preview unavailable';
    $('preview-empty-text').textContent = !state.local
      ? 'Start a new review with the public HTTPS address of the website.'
      : state.role === 'guest' ? 'The developer needs to reconnect the preview. You can still review saved notes.'
        : state.source === 'file' ? 'Run the bridge command to open a file or static folder.'
          : 'Start your local site and run the bridge command. Notes are still available.';
    $('open-setup').hidden = !!url || $('bridge-box').hidden;
    if (!$('bridge-box').hidden && !url) $('bridge-box').open = true;
    if (url && !previous?.url) $('bridge-box').open = false;
    $('open-preview').hidden = !url;
    $('client-open-preview').hidden = !url;
    if (url) $('open-preview').href = url;
    else $('open-preview').removeAttribute('href');
    if (url) $('client-open-preview').href = url;
    else $('client-open-preview').removeAttribute('href');
    $('refresh').disabled = !url;
    $('viewport-size').disabled = !url;
    void openPreview(url, state.local);
    renderPreviewStatus();
  }
  if (!previous || previous.notebookId !== state.notebookId || JSON.stringify(previous.notes) !== JSON.stringify(state.notes) ||
      (historyMode === 'sessions' && JSON.stringify(previous.sessions) !== JSON.stringify(state.sessions))) renderNotes();
  renderLiveDrafts();
  cloud?.pins();
  watchActionVersion();
  syncFixReview();
}

async function sendReviewNote(body, beforeSend) {
  const path = reviewApi + '/notes';
  const { visual_patch, ...image } = body.snapshot || {};
  const details = { ...body, snapshot: body.snapshot ? image : undefined };
  if (!state?.notebookId) return api(path, details, 'POST', true);
  try {
    const { pinPosition, pinWithPatch } = await notebookEvidenceModule;
    const view = preview.clientView();
    const page = currentNotebookRoute();
    const pin = body.pin || pinPosition(body, { ...view, page });
    if (visual_patch) pin.visual_patch = visual_patch;
    if (image.data && !pin.visual_patch && !body.canvas_composited) {
      try {
        const blob = (await localSnapshots).imageBlob({ url: 'data:image/webp;base64,' + image.data });
        details.pin = await pinWithPatch(pin, blob);
      } catch { details.pin = pin; }
    } else details.pin = pin;
    body.pin = details.pin;
    beforeSend();
    const result = await api(path, details, 'POST', true);
    if (image.data && result.note?.before?.id) {
      void evidenceReady.then(sync => sync.queueCrop(result.note.id, image, details.pin)).catch(error => {
        console.error('SiteNote snapshot crop', error.message);
        statusMessage('Snapshot crop: ' + error.message);
      });
    }
    notebooks?.changed(state.notebookId);
    return result;
  } catch (error) {
    if (error.status === 410) showReviewUnavailable(error.code);
    throw error;
  }
}
$('asset-sync-retry').onclick = () => evidenceSync?.drain();
$('reconnect-folder').onclick = async () => {
  if (folderHandle) {
    try {
      if (await folderHandle.requestPermission({ mode: 'read' }) !== 'granted') return;
      folderPermissionNeeded = false;
      $('folder-resume-text').textContent = 'Reconnect the folder to resume the live preview.';
      $('reconnect-folder').textContent = 'Reconnect folder';
      if (state.url) $('folder-resume').hidden = true;
    } catch { statusMessage('Folder access could not be restored.'); }
  }
  $('open-setup').click();
};

function currentNotebookRoute() {
  if (state?.local) return preview.localPage() || '/';
  if (preview.directRoute()) return preview.directRoute();
  try {
    const url = new URL(state?.url);
    return url.pathname + url.search + url.hash;
  } catch { return '/'; }
}

function pulsePin(id) {
  preview.frame.scrollIntoView({ block: 'nearest' });
  document.querySelector('[data-live-pin="' + CSS.escape(id) + '"]')?.animate(
    [{ outline: '1px solid currentColor' }, { outline: '8px solid transparent' }], { duration: 800 });
}

async function compareLiveNote(note) {
  const dialog = $('compare-dialog');
  dialog.close();
  try {
    const view = preview.clientView();
    const image = await captureWithTabFallback(view.viewport);
    if (!image) throw Error('The current preview could not be captured.');
    const livePin = note.livePin || note.pin;
    if (livePin.route === currentNotebookRoute()) {
      const { visualPinMatcher } = await notebookEvidenceModule;
      const matchPin = await visualPinMatcher(image, view);
      const match = matchPin(livePin);
      if (match) pixelMatches.set(note.id, match);
    }
    comparison($('compare-body'), note, note.after);
    $('compare-body').append(snapshotFigure('Current view', { ...image, viewport: view.viewport }));
  } catch (error) {
    statusMessage(error.message);
  }
  if (!dialog.open && !terminated) dialog.showModal();
  renderLiveDrafts();
}

function repinNote(note) {
  if (preview.frame.hidden) return statusMessage('Open the current preview before re-pinning.');
  // The modal Notes sheet makes the entire preview inert, including the placement button.
  const restoreSheet = clientSheet?.matches && !$('review-panel').hidden;
  if (restoreSheet) setNotesOpen(false);
  $('compare-dialog').close();
  const target = node('button', 'repin-overlay', 'Select the new pin location. Press Enter for the center or Escape to cancel.');
  target.type = 'button';
  $('preview-wrap').append(target);
  target.focus({ preventScroll: true });
  target.onkeydown = event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    target.remove();
    if (restoreSheet) setNotesOpen(true, notesOpener);
    $('compare-dialog').showModal();
    $('repin-note').focus({ preventScroll: true });
  };
  target.onclick = async event => {
    const r = preview.frame.getBoundingClientRect();
    const point = event.detail ? [Math.max(0, Math.min(100, (event.clientX - r.left) / r.width * 100)),
      Math.max(0, Math.min(100, (event.clientY - r.top) / r.height * 100))] : [50, 50];
    target.remove();
    const current = preview.clientView();
    let pin = { point, route: currentNotebookRoute(), viewport: { ...current.viewport, dpr: devicePixelRatio || 1 }, scroll: current.scroll };
    try {
      if (state.local) {
        const image = await preview.takeSnapshot();
        if (image) pin = await (await notebookEvidenceModule).pinWithPatch(pin, (await localSnapshots).imageBlob(image));
      }
      const response = await reviewFetch(root + '/api/notebooks/' + state.notebookId + '/feedback/' + note.id + '/repin',
        { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
          body: JSON.stringify({ version: note.version, pin }) });
      if (!response.ok) {
        const failure = await response.json();
        throw Error(failure.message || failure.error || 'Could not move the pin.');
      }
      pixelMatches.set(note.id, { point, match_state: 'reanchored', confidence: 1 });
      notebooks?.changed(state.notebookId);
      refreshState();
    } catch (error) { statusMessage(error.message); }
  };
}

let socket, reconnect, retrySync, refreshing = false, queued = false, terminated = false, wait = 800;
const liveDrafts = new Map();
let preferredMarkup, draftCardsSignature;

function markupTarget(item) {
  return [...item.strokes, ...(item.textAnnotations || [])].find(mark => mark.witness?.page && mark.witness.context)?.witness;
}

function jumpToMarkup(id, item) {
  guardViewChange(() => {
    if (!preview.focusTarget(markupTarget(item))) return statusMessage('Open the preview to jump to this markup.');
    preferredMarkup = id;
    preview.showNote(id.startsWith('note:') ? id : undefined);
    const notesWereOpen = !$('review-panel').hidden;
    setNotesOpen(false);
    preview.setMode('browse', true);
    if (notesWereOpen && id.startsWith('note:')) $(state.role === 'guest' ? 'client-browse' : 'browse').focus({ preventScroll: true });
    renderLiveDrafts();
  });
}

function receiveLiveDraft(message) {
  if (state?.role !== 'owner') return;
  if (message.draft) liveDrafts.set(message.id, message.draft);
  else liveDrafts.delete(message.id);
  renderLiveDrafts();
}

function renderLiveDrafts() {
  canvasEditor?.render();
  const region = $('live-drafts');
  const view = preview.clientView();
  const own = view.viewport;
  const planes = [], cards = [];
  const drafts = [...liveDrafts].map(([id, item]) => ({ id: 'draft:' + id, item, live: true }));
  const localPage = preview.localPage();
  const route = currentNotebookRoute();
  const direct = preview.isDirect();
  if (historyRoute !== route) {
    historyRoute = route;
    void canvasEditor?.refresh();
    if (state && historyMode === 'page') renderNotes();
  }
  const matchesViewport = item => direct && view.scroll && item.pin?.scroll?.page === route && !layoutMismatch(item.viewport, own);
  const saved = (state?.notes || []).flatMap(item => {
    if (!(item.strokes?.length || item.textAnnotations?.length || item.textPosition)) return [];
    if (!preview.hookConnected() && !matchesViewport(item)) return [];
    if (!showOnPreview(item)) return [];
    return [{ id: 'note:' + item.id, item }];
  });
  const pending = direct ? (clientReview?.pendingNotes() || []).filter(matchesViewport).map(item => ({
    id: 'pending:' + item.operationId, item
  })) : [];
  const groups = [...drafts, ...saved, ...pending];
  groups.sort((first, second) => Number(second.id === preferredMarkup) - Number(first.id === preferredMarkup));
  const targets = [];
  for (const { id, live, item: group } of groups) {
    group.strokes.forEach((item, index) => {
      if (!live && !item.witness?.page) return;
      if (item.witness) targets.push({ ...item.witness, id: id + ':s:' + index });
    });
    (group.textAnnotations || []).forEach((item, index) => {
      if (!live && !item.witness?.page) return;
      if (item.witness) targets.push({ ...item.witness, id: id + ':t:' + index });
    });
  }
  const routePins = (state?.notes || []).flatMap(item => {
    const pin = item.livePin || item.pin;
    return preview.hookConnected() && pin && pin.route === route && !layoutMismatch(pin.viewport, own) ? [{ item, pin }] : [];
  });
  for (const { item, pin } of routePins) {
    if (pin.dom?.key) targets.unshift({ ...pin.dom, id: 'pin:' + item.id, notebookPin: true });
  }
  const matched = preview.checkLiveTargets(targets);
  const currentKey = [route, view.key, ...routePins.map(({ item }) => item.id + ':' + JSON.stringify(item.livePin || item.pin))].join('|');
  if (pixelMatchKey !== currentKey) {
    pixelMatchKey = currentKey;
    pixelMatches.clear();
    clearTimeout(pixelMatchTimer);
    const unmatched = routePins.filter(({ item, pin }) => pin.visual_patch && !matched.has('pin:' + item.id)).slice(0, 20);
    if (state?.local && preview.canSnapshot() && unmatched.length) {
      pixelMatchTimer = setTimeout(async () => {
        const image = await preview.takeSnapshot().catch(() => undefined); // Optional pin matching only.
        if (!image || pixelMatchKey !== currentKey) return;
        try {
          const { visualPinMatcher } = await notebookEvidenceModule;
          const matchPin = await visualPinMatcher(image, view);
          for (const { item, pin } of unmatched) {
            const match = matchPin(pin);
            if (pixelMatchKey !== currentKey) return;
            if (match) pixelMatches.set(item.id, match);
            await new Promise(resolve => setTimeout(resolve, 0));
          }
        } catch {}
        renderLiveDrafts();
      }, 500);
    }
  }
  pinMatches.clear();
  if (routePins.length && own.width && own.height) {
    const plane = node('div', 'live-draft-view notebook-live-pins');
    plane.style.width = own.width + 'px';
    plane.style.height = own.height + 'px';
    for (const { item, pin } of routePins) {
      const match = matched.get('pin:' + item.id) || pixelMatches.get(item.id) ||
        (item.livePin && pin.route === route && JSON.stringify(pin.scroll) === JSON.stringify(view.scroll)
          ? { point: pin.point, match_state: 'reanchored', confidence: 1 } : undefined);
      if (!match?.point.every(n => n >= 0 && n <= 100)) continue;
      pinMatches.set(item.id, match);
      // Keep resolved pins locatable without painting them by default.
      if (!showOnPreview(item)) continue;
      const control = node('button', 'markup-badge', '#' + (state.notes.indexOf(item) + 1));
      control.type = 'button';
      control.dataset.livePin = item.id;
      control.dataset.matchState = match.match_state;
      control.setAttribute('aria-label', 'Open pin for ' + item.text);
      control.dataset.pinEdge = match.point[0] < 50 ? 'end' : 'start';
      control.style.setProperty('--pin-x', match.point[0] + '%');
      control.style.top = 'clamp(32px, ' + match.point[1] + '%, 100%)';
      control.onclick = () => {
        filter = historyMode = 'all';
        $('history-filter').value = 'all';
        $('search').value = '';
        renderNotes();
        setNotesOpen(true);
        const card = $('notes').querySelector('[data-id="' + CSS.escape(item.id) + '"]');
        card?.scrollIntoView({ block: 'nearest' });
        card?.querySelector('[data-action="locate"]')?.focus({ preventScroll: true });
      };
      plane.append(control);
    }
    if (plane.hasChildNodes()) planes.push(plane);
  }
  for (const badge of $('notes').querySelectorAll('[data-pin-status]')) {
    const pin = state?.notes.find(item => item.id === badge.dataset.pinStatus);
    const anchor = pin?.livePin || pin?.pin;
    if (!anchor) continue;
    changeText(badge, anchor.route !== route ? 'Other page · ' + anchor.route :
      layoutMismatch(anchor.viewport, own) ? 'Captured at ' + anchor.viewport.width + '×' + anchor.viewport.height :
        pinMatches.has(pin.id) ? 'On current view' : 'Layout changed');
  }
  function project(item, match) {
    const source = item.witness;
    if (!source || !match || !own.width || !own.height) return;
    const [xScale, yScale] = match.size.map((value, index) => value / source.size[index]);
    const scale = Math.sqrt(xScale * yScale);
    if (scale < .3 || scale > 3 || Math.max(xScale, yScale) / Math.min(xScale, yScale) > 1.35) return;
    const point = ([x, y]) => [
      match.point[0] + (x - source.point[0]) * source.viewport.width / own.width * scale,
      match.point[1] + (y - source.point[1]) * source.viewport.height / own.height * scale
    ];
    if (!item.points) return { ...item, position: point(item.position), alignment: item.position };
    const size = item.size * Math.min(source.viewport.width, source.viewport.height) / Math.min(own.width, own.height) * scale;
    return { size, points: item.points.map(point) };
  }
  function renderMarks(container, strokes, labels, width, height) {
    if (strokes.length) container.append(strokeOverlay(strokes, width, height));
    for (const { text, position, alignment } of labels) {
      const label = node('span', 'snapshot-text', text);
      positionNoteLabel(label, position);
      if (alignment) label.style.translate = `-${alignment[0]}% -${alignment[1]}%`;
      container.append(label);
    }
  }
  let offscreen = false;
  for (const { noteId, strokes: originalStrokes, textAnnotations, offset } of visualMarkup?.visible() || []) {
    if (noteId && !state?.notes.some(note => note.id === noteId && showOnPreview(note))) continue;
    const shift = ([x, y]) => [x, y + offset];
    const strokes = originalStrokes.map(mark => ({ ...mark, points: mark.points.map(shift) }));
    const labels = (textAnnotations || []).map(mark => ({ ...mark, position: shift(mark.position), alignment: mark.position }));
    if (!strokes.length && !labels.length) continue;
    const plane = node('div', 'live-draft-view saved-markup viewport-markup');
    plane.style.width = own.width + 'px';
    plane.style.height = own.height + 'px';
    renderMarks(plane, strokes, labels, own.width, own.height);
    planes.push(plane);
  }
  for (const { id, live, item } of groups) {
    const { strokes: originalStrokes } = item;
    const originalLabels = item.textAnnotations?.length ? item.textAnnotations : item.textPosition ? [{ text: item.text, position: item.textPosition }] : [];
    function fallback(mark) {
      const savedScroll = direct && !live ? item.pin?.scroll : mark.scroll;
      const current = direct ? view.scroll : preview.hookConnected() ? preview.currentScroll() : undefined;
      if (!current || !savedScroll || savedScroll.page !== (direct ? route : localPage)) return;
      const tile = savedScroll.tile || [0, 0, item.viewport.width, item.viewport.height];
      const source = savedScroll.viewport || item.viewport;
      const point = ([x, y]) => [((x * item.viewport.width / 100 - tile[0]) * source.width / tile[2] + savedScroll.x - current.x) / own.width * 100,
        ((y * item.viewport.height / 100 - tile[1]) * source.height / tile[3] + savedScroll.y - current.y) / own.height * 100];
      return mark.points ? { ...mark, points: mark.points.map(point) } : { ...mark, position: point(mark.position), alignment: mark.position };
    }
    const projectedStrokes = originalStrokes.map((mark, index) => project(mark, matched.get(id + ':s:' + index)) || fallback(mark));
    const projectedLabels = originalLabels.map((mark, index) => project(mark, matched.get(id + ':t:' + index)) || fallback(mark));
    const strokes = projectedStrokes.filter(Boolean);
    const labels = projectedLabels.filter(Boolean);
    const inView = ([x, y]) => x >= 0 && x <= 100 && y >= 0 && y <= 100;
    if (!live && item.status === 'open' && !labels.some(label => inView(label.position)) &&
        !strokes.some(stroke => stroke.points.some(inView))) offscreen = true;
    if ((strokes.length || labels.length) && own.width && own.height) {
      const plane = node('div', 'live-draft-view');
      plane.style.width = own.width + 'px';
      plane.style.height = own.height + 'px';
      renderMarks(plane, strokes, labels, own.width, own.height);
      if (!live && direct) plane.classList.add('saved-markup', 'viewport-markup');
      else if (!live) {
        plane.classList.add('saved-markup');
        plane.classList.toggle('selected-markup', id === preferredMarkup);
        const open = () => {
          preferredMarkup = id;
          filter = 'all';
          $('search').value = '';
          renderNotes();
          setNotesOpen(true);
          const card = [...$('notes').querySelectorAll('.note-card')].find(element => element.dataset.id === item.id);
          card?.querySelector('[data-action]')?.focus({ preventScroll: true });
          card?.scrollIntoView({ block: 'nearest' });
          renderLiveDrafts();
        };
        plane.onclick = open;
        const point = labels.find(label => inView(label.position))?.position || strokes.flatMap(stroke => stroke.points).find(inView);
        if (point && !pinMatches.has(item.id)) {
          const badge = node('button', 'markup-badge', '#' + (state.notes.findIndex(note => note.id === item.id) + 1));
          badge.type = 'button';
          badge.setAttribute('aria-label', 'Open review note ' + (state.notes.findIndex(note => note.id === item.id) + 1));
          badge.dataset.pinEdge = point[0] < 50 ? 'end' : 'start';
          badge.style.setProperty('--pin-x', point[0] + '%');
          badge.style.top = 'clamp(32px, ' + point[1] + '%, 100%)';
          plane.append(badge);
        }
      }
      planes.push(plane);
    }
    if (live) cards.push({ id, item, strokes: originalStrokes.filter((_, index) => !projectedStrokes[index]),
      labels: originalLabels.filter((_, index) => !projectedLabels[index]) });
  }
  preview.setCanvasNotes(saved.map(({ id }) => id), offscreen);
  region.hidden = !cards.length && !planes.length;
  $('live-draft-marks').replaceChildren(...planes);
  $('live-draft-caption').hidden = !cards.length;
  changeText($('live-draft-status'), cards.length > 1 ? 'Live client drafts' : cards.length ? 'Live client draft' : '');
  const context = $('live-draft-context');
  context.hidden = !cards.some(card => card.strokes.length || card.labels.length);
  changeText(context, preview.hookConnected() ? 'Marks appear on the site when their target is visible.' : 'Client sketch from their preview.');
  const signature = JSON.stringify([preview.hookConnected(), cards]);
  if (draftCardsSignature === signature) return;
  draftCardsSignature = signature;
  const focused = document.activeElement?.dataset.draftJump;
  const list = $('live-draft-notes');
  list.replaceChildren(...cards.map(({ id, item, strokes, labels }) => {
    const card = node('div', 'live-draft-card');
    const canJump = preview.hookConnected() && markupTarget(item);
    const content = canJump ? node('button', 'button live-draft-jump') : card;
    if (canJump) {
      content.type = 'button';
      content.dataset.draftJump = id;
      content.append(node('span', '', 'Jump to markup'));
      content.onclick = () => jumpToMarkup(id, item);
      card.append(content);
    }
    if (strokes.length || labels.length) {
      const { width, height } = item.viewport;
      const sketch = node('span', 'live-draft-sketch');
      sketch.setAttribute('aria-hidden', 'true');
      sketch.style.aspectRatio = width + ' / ' + height;
      sketch.style.maxWidth = 126 * width / height + 'px';
      renderMarks(sketch, strokes, labels, width, height);
      content.append(sketch);
    }
    if (item.text) card.append(node('p', '', item.text));
    if (item.textAnnotations.length) card.append(node('p', 'sr-only', item.textAnnotations.map(label => label.text).join('\n')));
    return card;
  }));
  if (focused) [...list.querySelectorAll('button')].find(button => button.dataset.draftJump === focused)?.focus({ preventScroll: true });
}

function connection(text, online = false) {
  $('connection').hidden = false;
  $('connection').dataset.online = String(online);
  changeText($('connection'), 'Sync ' + text.toLowerCase());
  const clientStatus = $('client-connection');
  clientStatus.hidden = state?.role !== 'guest' || online;
  changeText(clientStatus, online ? '' : text === 'Offline' ? 'Offline · feedback stays on this device' : text + '…');
  $('live-sharing').hidden = state?.role !== 'guest';
  changeText($('live-sharing'), online ? 'Developer sees your draft live' : 'Draft stays here while offline');
}
function sessionMessage(title, message, retry) {
  $('session-message').hidden = false;
  $('session-title').textContent = title;
  $('session-detail').textContent = message;
  $('retry-session').hidden = !retry;
  $('home-link').hidden = retry;
}
function exportExpiredEvidence(recovery) {
  const button = $('download-expired-draft');
  button.hidden = true;
  const currentEvidence = clientReview?.exportEvidence();
  void (async () => {
    const storage = await localSnapshots;
    let snapshot = await currentEvidence;
    if (snapshot) await storage.notebookMeta(recovery + ':evidence', snapshot);
    else snapshot = await storage.notebookMeta(recovery + ':evidence');
    if (!clientReview) {
      let scope;
      try { scope = sessionStorage.getItem(recovery + ':scope'); } catch {}
      if (scope) {
        const route = await storage.notebookMeta('unsaved_route:' + scope);
        const draft = route && await storage.notebookMeta('unsaved_draft:' + scope + ':' + route);
        const pending = await storage.listPendingCommits(scope).catch(() => []);
        snapshot ??= pending.findLast(entry => entry.body.snapshot)?.body.snapshot;
        const notes = [...new Set([draft?.text, ...pending.map(entry => entry.body.text),
          ...(draft?.annotations || []).map(annotation => annotation.text), draft?.canvas?.inline?.text,
          ...(draft?.canvas?.changes || []).map(([, shape]) => shape?.props.text)].filter(Boolean))].join('\n\n');
        if (notes && !$('expired-draft-text').value) {
          $('expired-draft-text').value = notes;
          $('expired-draft').hidden = $('copy-expired-draft').hidden = false;
        }
      }
    }
    if (!snapshot) return;
    button.hidden = false;
    button.textContent = snapshot.markupOnly ? 'Download markup WebP' : 'Download annotated screenshot';
    $('expired-draft').hidden = false;
    button.onclick = () => storage.downloadSnapshot(storage.imageBlob({ url: 'data:image/webp;base64,' + snapshot.data }), snapshot.id);
  })().catch(() => {});
}
$('copy-expired-draft').onclick = () => copy($('expired-draft-text'), 'Draft text copied.', $('session-detail'));
function showReviewUnavailable(ended = false) {
  if (terminated) return;
  terminated = true;
  const linkEnded = typeof ended === 'string' && ended.startsWith('LINK_');
  if (linkEnded) {
    const recovery = 'sitenote.expired.' + key;
    let text = clientReview?.draftText() || '';
    try {
      if (text) sessionStorage.setItem(recovery, text);
      else text = sessionStorage.getItem(recovery) || '';
    } catch {}
    $('expired-draft-text').value = text;
    $('expired-draft').hidden = !text;
    $('copy-expired-draft').hidden = !text;
    exportExpiredEvidence(recovery);
  }
  clientReview?.stop();
  canvasEditor?.stop();
  evidenceSync?.stop();
  $('asset-sync').hidden = true;
  setNotesOpen(false);
  document.body.classList.remove('client-review');
  clearTimeout(retrySync);
  clearTimeout(reconnect);
  socket?.close();
  void openPreview('', state?.local ?? false);
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  if (previewFullscreen()) {
    showPreviewFullscreen(false);
    if (nativeFullscreen && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  $('workspace').hidden = true;
  for (const id of ['project', 'share', 'client-presence', 'owner-settings-open']) $(id).hidden = true;
  $('connection').hidden = true;
  if (ended === 'TEMPORARY_EXPIRED') {
    sessionMessage('Temporary notebook expired', 'Start a new review, or sign in to keep your next notebook.', false);
  } else sessionMessage(ended === 'LINK_EXPIRED' ? 'Client link expired' : ended === 'LINK_REVOKED' ? 'Client link revoked' : ended ? 'Client access ended' : 'Review link unavailable', ended ?
    'Ask the developer for a new review link if you need to continue.' : 'Check the full link with the person who shared it.', false);
  $('home-link').focus({ preventScroll: true });
}
async function refreshState() {
  if (terminated) return;
  if (refreshing) { queued = true; return; }
  refreshing = true;
  clearTimeout(retrySync);
  try {
    const next = await api(reviewApi);
    if (terminated) return;
    if (!['owner', 'guest'].includes(next.role)) throw Error('The notebook returned an unexpected response.');
    const initializing = !state;
    $('session-message').hidden = true;
    $('workspace').hidden = false;
    render(next);
    if (initializing) {
      await setupDrawing();
      restoreDraft();
      const scope = state.roomId + ':' + state.draftId + ':' + reviewSessionId;
      if (!state.temporary) try { sessionStorage.setItem('sitenote.expired.' + key + ':scope', scope); } catch {}
      void clientReview?.start(scope).then(restoreHeldSnapshot);
      void connect();
      const intent = state.temporary && account?.signedIn() && account.takeTemporaryIntent();
      if (intent) void promoteTemporaryNotebook(intent === 'share');
      else if (search.get('invite') === '1' && state.role === 'owner' && state.guest) {
        search.delete('invite');
        history.replaceState(null, '', location.pathname);
        $('share').click();
      }
    }
    void canvasEditor?.refresh();
    const live = socket?.readyState === WebSocket.OPEN;
    connection(live ? 'Live' : navigator.onLine ? 'Connecting' : 'Offline', live);
  } catch (error) {
    if (terminated) return;
    if (error.code === 'SIGN_IN_REQUIRED' && account && !account.signedIn()) {
      account.showSignIn(accountError?.message);
    } else if ([401, 403, 404, 410].includes(error?.status)) {
      showReviewUnavailable(error.code || (error.status === 401 || error.status === 403));
    } else {
      connection('Offline');
      if (!state) sessionMessage('Could not open this review', error.message, true);
      retrySync = setTimeout(refreshState, 6000);
    }
  } finally {
    refreshing = false;
    if (queued) { queued = false; refreshState(); }
  }
}
let connecting = false;
async function connect() {
  if (!state || terminated || connecting || (socket && socket.readyState <= WebSocket.OPEN)) return;
  clearTimeout(reconnect);
  let token;
  connecting = true;
  try { token = await account?.getToken(); }
  catch {
    connection('Reconnecting');
    reconnect = setTimeout(connect, wait);
    return;
  } finally { connecting = false; }
  if (terminated) return;
  const url = new URL(root + '/live', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('key', key);
  if (reviewSessionId) url.searchParams.set('sid', reviewSessionId);
  socket = token ? new WebSocket(url, ['sitenote', token]) : new WebSocket(url);
  socket.onmessage = event => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (['LINK_REVOKED', 'LINK_EXPIRED'].includes(message.type)) return showReviewUnavailable(message.type);
    if (message.type === 'client_disconnected_packet_ready') {
      if (reviewRoute[1] === 'owner') downloadPacket(message.version);
      return;
    }
    if (message.type === 'draft') {
      receiveLiveDraft(message);
      return;
    }
    if (message.type === 'laser:point') { canvasEditor?.receive(message); return; }
    if (message.type === 'ready') {
      wait = 800;
    }
    if (message.type === 'ready' || message.type === 'changed') refreshState();
  };
  socket.onclose = event => {
    if (liveDrafts.size) {
      liveDrafts.clear();
      renderLiveDrafts();
    }
    if (terminated) return;
    if (event.code === 4003) return showReviewUnavailable(true);
    if (event.code === 4012) return showReviewUnavailable('TEMPORARY_EXPIRED');
    if ([4010, 4011].includes(event.code)) return showReviewUnavailable(event.code === 4010 ? 'LINK_REVOKED' : 'LINK_EXPIRED');
    connection('Reconnecting');
    reconnect = setTimeout(connect, wait);
    wait = Math.min(wait * 2, 12000);
  };
}
notebookInitialization = Promise.all([notebookModules, accountReady]).then(([{ notebookLibrary }]) => {
  notebooks = notebookLibrary({ route: reviewRoute?.[1], ownerKey: reviewRoute?.[1] === 'owner' ? key : undefined,
    account: legacyLibrary || account?.mode === 'local' ? undefined : account,
    update: source => {
      if (source) updateSource();
      updateCreateButton();
      const list = notebooks?.list() || [];
      shelfController?.setNotebooks(list);
      orbitController?.setUserNotebooks(list);
    },
    refresh: refreshState, notify: statusMessage, mcpChanged: () => { if (state?.role === 'owner') updateMcpConfig(); } });
  if (state?.role === 'owner') {
    if (state.notebookId) notebooks.setActive(state.notebookId);
    else void notebooks.rememberLocal(state);
  }
  return notebooks;
});
$('retry-session').onclick = () => { refreshState(); void connect(); };
let shelfController, orbitController;
async function createNotebookFromShelf({ title, source = 'url', url, port, fileName, mode, groupId = null }) {
  const cleanTitle = (title || '').trim();
  if (!cleanTitle) throw Error('Enter a site title.');

  const library = await notebookInitialization;
  const enabled = await library.ready;
  const { normalizeSource } = await notebookNormalization;
  const { assignNotebookGroup } = await notebookGroupsModule;
  const rawMode = mode === 'SLATE' ? 'solo' : 'client';
  const libraryMode = mode === 'SLATE' ? 'flight_deck' : 'client_review';

  let preview_source = 'live_url';
  let raw_source = '';
  let sessionPayload;

  if (source === 'local') {
    const localNorm = normalizeSource('localhost', port);
    const portNum = Number(localNorm.source_origin?.split(':').at(-1));
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw Error('Enter a local port between 1 and 65535.');
    }
    preview_source = 'localhost';
    raw_source = String(portNum);
    sessionPayload = { name: cleanTitle, source: 'local', port: portNum, mode: rawMode };
  } else if (source === 'file') {
    const cleanFile = (fileName || '').trim();
    if (!cleanFile) throw Error('Select a local HTML, asset, or screenshot file.');
    preview_source = 'file_folder';
    raw_source = cleanFile;
    sessionPayload = { name: cleanTitle, source: 'file', mode: rawMode };
  } else {
    let cleanUrl = (url || '').trim();
    if (cleanUrl && !cleanUrl.includes('://')) cleanUrl = 'https://' + cleanUrl;
    let parsed;
    try { parsed = new URL(cleanUrl); } catch {}
    if (parsed?.protocol !== 'https:' || parsed.origin === location.origin) {
      throw Error('Enter a public HTTPS target URL (e.g. https://example.com).');
    }
    preview_source = 'live_url';
    raw_source = cleanUrl;
    sessionPayload = { name: cleanTitle, source: 'url', url: cleanUrl, mode: rawMode };
  }

  const normalized = normalizeSource(preview_source, raw_source);

  if (enabled) {
    const result = await library.request('/api/notebooks/open-or-create', {
      project_name: cleanTitle,
      mode: libraryMode,
      preview_source,
      raw_source,
      ...normalized,
      start_fresh: true
    }, { idempotencyKey: newId() });
    await library.reload();
    if (groupId) assignNotebookGroup(result.notebook_id, groupId);
    return library.list().find(r => r.notebook_id === result.notebook_id) || {
      notebook_id: result.notebook_id,
      project_name: cleanTitle,
      mode: libraryMode,
      preview_source,
      raw_source,
      groupId: groupId || null,
      ...normalized,
      last_opened_at: Date.now(),
      total_count: 0,
      open_count: 0,
      is_archived: false
    };
  }

  const result = await api('/api/sessions', {
    ...sessionPayload,
    ...(signedOut() ? { temporary: true } : {}),
    operationId: newId()
  });
  const nbId = result.owner.slice(0, 32);
  const cleanGroup = groupId ? assignNotebookGroup(nbId, groupId) : null;
  const row = {
    notebook_id: nbId,
    owner_key: result.owner,
    project_name: cleanTitle,
    project_slug: cleanTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
    mode: libraryMode,
    preview_source,
    raw_source,
    groupId: cleanGroup,
    ...normalized,
    last_opened_at: Date.now(),
    total_count: 0,
    open_count: 0,
    share_link_status: result.guest ? 'active' : 'none',
    active_share_slug: result.guest,
    is_archived: false
  };
  await library.saveLocal(row);
  return row;
}
async function openNotebookFromShelf(item) {
  if (item.owner_key) {
    location.assign('/owner/' + encodeURIComponent(item.owner_key));
    return;
  }
  const library = await notebookInitialization;
  const enabled = await library.ready;
  if (enabled && item.notebook_id) {
    const result = await library.request('/api/notebooks/open-or-create', {
      selected_notebook_id: item.notebook_id,
      project_name: item.title,
      mode: item.mode === 'SLATE' ? 'flight_deck' : 'client_review',
      preview_source: item.preview_source || 'live_url',
      raw_source: item.raw_source || ('https://' + item.domain)
    }, { idempotencyKey: newId() });
    location.assign('/owner/' + encodeURIComponent(result.owner));
    return;
  }
  const createForm = $('create');
  const srcType = item.preview_source === 'localhost' ? 'local' : item.preview_source === 'file_folder' ? 'file' : 'url';
  createForm.elements.mode.value = item.mode === 'SLATE' ? 'solo' : 'client';
  createForm.elements.source.value = srcType;
  $('name').value = item.title;
  if (srcType === 'local') $('port').value = String(item.raw_source || '3000').split(':').pop();
  else if (srcType === 'file') $('folder-label').value = item.raw_source || '';
  else $('url').value = item.raw_source || ('https://' + item.domain);
  updateSource();
  updateCreateButton();
  await submitNotebook({}, false);
  const errorText = $('create-error').textContent.trim();
  if (errorText) throw Error(errorText);
}
async function showHome() {
  const { setupHomeSettings } = await homeSettingsModule;
  setupHomeSettings({ copy, update: () => {
    updateSource();
    $('create').dispatchEvent(new Event('input', { bubbles: true }));
    updateCreateButton();
  }, async getToken() {
    if (signedOut()) { account.startSignIn(); return; }
    const library = await notebookInitialization;
    if (!await library.ready) throw Error('Personal API tokens are available on the SiteNote Worker.');
    return (await library.request('/api/dev/agent-key', {})).agentKey;
  } }).show(signedOut() ? 'solo' : 'client');
  $('home').hidden = false;

  const showClassic = classicHomeMode && !isWorkspaceRoute;
  $('classic-switch-orbit').hidden = !showClassic;
  if (showClassic) {
    orbitController?.unmount();
    shelfController?.unmount();
    document.body.classList.remove('orbit-active', 'shelf-active', 'workspace-open');
    $('orbit-root').hidden = true;
    $('shelf-root').hidden = true;
  } else if (isWorkspaceRoute) {
    const { initShelfHero } = await shelfHeroModule;
    orbitController?.unmount();
    document.body.classList.remove('orbit-active');
    document.body.classList.add('shelf-active');
    const openCreateForm = legacyLibrary || search.has('create');
    document.body.classList.toggle('workspace-open', openCreateForm);
    if (!shelfController) {
      shelfController = initShelfHero({
        openMcpSettings: () => $('home-settings-open').click(),
        openNotebook: openNotebookFromShelf,
        createNotebook: createNotebookFromShelf,
        deleteNotebook: async item => {
          const library = await notebookInitialization;
          await library.deleteNotebook(item);
        }
      });
      const backBtn = $('workspace-back-shelf');
      if (backBtn) {
        backBtn.onclick = () => {
          if (legacyLibrary) {
            location.assign('/workspace');
            return;
          }
          const url = new URL(location.href);
          if (url.searchParams.has('create')) {
            url.searchParams.delete('create');
            history.replaceState(history.state, '', url);
          }
          document.body.classList.remove('workspace-open');
          shelfController?.mount();
          $('shelf-workspace-btn').focus({ preventScroll: true });
        };
      }
      void notebookInitialization.then(library => {
        shelfController?.setNotebooks(library?.list() || []);
      });
    }
    if (!openCreateForm) shelfController?.mount();
    // The Workspace shell is usable before the notebook request finishes.
    window.__sitenoteReady?.();
  } else {
    const { initOrbitHero } = await orbitHeroModule;
    shelfController?.unmount();
    document.body.classList.remove('shelf-active', 'workspace-open');
    document.body.classList.add('orbit-active');
    if (!orbitController) {
      orbitController = initOrbitHero({
        isLoggedIn: () => !signedOut(),
        getAccount: () => (!localSignedOut && account?.getUser
          ? account.getUser()
          : { signedIn: false, local: false, name: '', email: '', initial: '', imageUrl: '' }),
        signOut: async () => {
          localSignedOut = true;
          if (account?.signOut) await account.signOut();
          orbitController?.setUserNotebooks([]);
          orbitController?.syncAccount?.();
        },
        openSettings: () => $('home-settings-open').click(),
        mountAuth: (container, onAuthenticated, auth) =>
          account
            ? account.mountInlineAuth(container, async () => {
                localSignedOut = false;
                if (account.resumeOwner()) return;
                const library = await notebookInitialization;
                await library.ready.catch(() => {});
                if (restorePendingNotebook()) {
                  await submitNotebook({}, true);
                  return;
                }
                return onAuthenticated();
              }, auth)
            : Promise.resolve({ available: false }),
        reloadNotebooks: async () => {
          const library = await notebookInitialization;
          await library.reload().catch(() => {});
          return library.list();
        },
        getMcpConfig: async () => {
          const existingCfg = $('home-mcp-config')?.value?.trim();
          if (existingCfg && !existingCfg.includes('YOUR_PERSONAL_API_TOKEN')) return existingCfg;
          let token = 'YOUR_PERSONAL_API_TOKEN';
          if (!signedOut()) {
            try {
              const library = await notebookInitialization;
              if (await library.ready) {
                token = (await library.request('/api/dev/agent-key', {})).agentKey || token;
              }
            } catch {}
          }
          return JSON.stringify({
            mcpServers: {
              sitenote: {
                type: 'http',
                url: new URL('/mcp', location.origin).href,
                headers: { Authorization: 'Bearer ' + token }
              }
            }
          }, null, 2);
        },
        verifyMcp: async () => {
          const ping = await fetch('/__sitenote_notebook/favicon.svg', { method: 'HEAD', signal: AbortSignal.timeout(4000) }).catch(() => null);
          return !!ping?.ok;
        },
        createNotebook: createNotebookFromShelf,
        openUserNotebook: openNotebookFromShelf
      });
      void notebookInitialization.then(library => {
        orbitController?.setUserNotebooks(library?.list() || []);
      });
    }
    orbitController?.mount();
    // Mount and library readiness are separate so a slow library cannot block Home.
    window.__sitenoteReady?.({
      shelfReady: notebookInitialization.then(library => library.ready).catch(() => {})
    });
  }
}
async function startReview() {
  if (!key) {
    await accountReady;
    if (account?.signedIn()) {
      if (account.resumeOwner()) return false;
      if (legacyLibrary) {
        $('back-to-notebooks').hidden = false;
        $('legacy-notebooks-help').hidden = false;
        $('create-title').textContent = 'Open older notebooks';
        $('create-title').parentElement.classList.add('legacy-start');
      }
      await showHome();
      await notebookInitialization.then(library => library.ready).catch(() => {});
      if (!legacyLibrary && restorePendingNotebook()) void submitNotebook({}, true);
    } else if (signedOut() && !classicHomeMode && !legacyLibrary && !accountError &&
        account?.mode === 'clerk' && ['signin', 'signup'].includes(search.get('auth'))) {
      if (isWorkspaceRoute) {
        const url = new URL(location.href);
        url.pathname = '/';
        url.searchParams.delete('workspace');
        location.replace(url);
        return;
      }
      await showHome();
      void orbitController.openOnboarding(search.get('auth'));
    } else if (signedOut() && (['signin', 'signup'].includes(search.get('auth')) || legacyLibrary)) {
      document.body.classList.remove('orbit-active', 'shelf-active', 'workspace-open');
      account.showSignIn(accountError?.message || (account.mode === 'unconfigured' ? 'SiteNote sign-in is not configured.' : undefined));
    } else if (!account && accountError) {
      document.body.classList.remove('orbit-active', 'shelf-active', 'workspace-open');
      sessionMessage('Could not load SiteNote', 'Reload the page to try again.', false);
    } else {
      await showHome();
      await notebookInitialization.then(library => library.ready).catch(() => {});
      if (signedOut()) {
        $('home-sign-in').hidden = false;
        if (!restorePendingNotebook()) updateCreateButton();
      }
    }
    return;
  }
  document.body.classList.remove('orbit-active', 'shelf-active', 'workspace-open');
  $('home').hidden = true;
  sessionMessage('Opening your review…', 'Loading the preview and saved notes.', true);
  $('retry-session').hidden = true;
  await accountReady;
  if (reviewRoute?.[1] === 'owner' && (legacyLibrary || account?.mode === 'local')) {
    await notebookInitialization.then(library => library.ready).catch(() => {});
  }
  await refreshState();
  window.addEventListener('online', () => { refreshState(); void connect(); });
  window.addEventListener('offline', () => connection('Offline'));
}
