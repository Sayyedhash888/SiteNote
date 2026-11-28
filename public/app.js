const $ = id => document.getElementById(id);
const root = '/__scopeshield_notebook';
const reviewRoute = /^\/(owner|r)\/([^/]+)\/?$/.exec(location.pathname);
const key = reviewRoute?.[2];
const reviewApi = '/api/session/' + encodeURIComponent(key || '');
let draftKey;
let state, filter = 'all', toastTimer, createRequest;

function statusMessage(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 4300);
}
function changeText(node, value) {
  if (node.textContent !== value) node.textContent = value;
}
async function api(path, body) {
  let response;
  try {
    response = await fetch(root + path, body ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(20000)
    } : { signal: AbortSignal.timeout(10000) });
  } catch {
    throw Error('The notebook could not be reached. Check your connection and try again.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(Error(data.error || 'ScopeShield could not complete this request. Try again.'), { status: response.status, note: data.note });
  return data;
}
function newId() { return crypto.randomUUID(); }
function updateSource() {
  const live = $('create').elements.source.value === 'url';
  $('url-fields').hidden = !live;
  $('local-fields').hidden = live;
  $('url').required = live;
  $('port').required = !live;
  $('create-error').textContent = '';
}
$('create').addEventListener('change', event => { if (event.target.name === 'source') updateSource(); });

function fieldError(id, message, output) {
  $(id).setAttribute('aria-invalid', 'true');
  $(output).textContent = message;
  $(id).focus();
}
for (const id of ['name', 'url', 'port', 'note', 'feedback']) {
  $(id).addEventListener('input', event => event.target.removeAttribute('aria-invalid'));
}

$('create').onsubmit = async event => {
  event.preventDefault();
  const source = $('create').elements.source.value;
  const name = $('name').value.trim();
  const url = $('url').value.trim();
  const port = $('port').valueAsNumber;
  if (!name) return fieldError('name', 'Enter a project name.', 'create-error');
  if (source === 'url') {
    let previewUrl;
    try { previewUrl = new URL(url); } catch {}
    if (previewUrl?.protocol !== 'https:' || previewUrl.origin === location.origin) {
      return fieldError('url', 'Enter a public HTTPS preview URL.', 'create-error');
    }
  }
  if (source === 'local' && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    return fieldError('port', 'Enter a port between 1 and 65535.', 'create-error');
  }
  const details = { name, source, ...(source === 'url' ? { url } : { port }) };
  const signature = JSON.stringify(details);
  if (createRequest?.signature !== signature) createRequest = { signature, operationId: newId() };
  const button = $('create-button');
  button.disabled = true;
  $('create-error').textContent = '';
  button.firstChild.textContent = 'Creating review…';
  try {
    const result = await api('/api/sessions', { ...details, operationId: createRequest.operationId });
    location.assign('/owner/' + result.owner);
  } catch (error) {
    $('create-error').textContent = error.message;
    button.disabled = false;
    button.firstChild.textContent = 'Create review';
  }
};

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
function snapshotFigure(label, snapshot, strokes = []) {
  const figure = node('figure', 'snapshot');
  figure.append(node('figcaption', '', snapshot ? `${label} · ${snapshot.viewport.width} × ${snapshot.viewport.height}` : label));
  if (!snapshot) {
    figure.append(node('p', 'hint', 'This item was saved before snapshots were available.'));
    if (strokes.length) {
      const legacy = strokeOverlay(strokes, 900, 550);
      legacy.classList.add('legacy-drawing');
      figure.append(legacy);
    }
    return figure;
  }
  const container = node('div', 'snapshot-image');
  const image = node('img');
  image.alt = label + (strokes.length ? ', with reviewer marks' : '');
  image.width = snapshot.width;
  image.height = snapshot.height;
  image.addEventListener('error', () => {
    container.replaceChildren(node('p', 'error', 'This image is unavailable. Reopen this comparison to try again.'));
    container.dispatchEvent(new Event('snapshot-error', { bubbles: true }));
  }, { once: true });
  image.src = snapshot.url || root + reviewApi + '/snapshots/' + snapshot.id;
  container.append(image);
  if (strokes.length) container.append(strokeOverlay(strokes, snapshot.width, snapshot.height));
  figure.append(container);
  return figure;
}
function comparison(container, note, after = note.after) {
  container.replaceChildren(snapshotFigure('Before', note.before, note.strokes));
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

function renderNotes() {
  const list = $('notes');
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  const openHistory = new Set([...list.querySelectorAll('details[open]')].map(item => item.closest('article').dataset.id));
  $('count').textContent = state.notes.length;
  $('search').hidden = state.notes.length < 5 && !$('search').value;
  for (const button of document.querySelectorAll('[data-filter]')) button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
  const search = $('search').value.trim().toLocaleLowerCase();
  const notes = state.notes.filter(note => (filter === 'all' || filter === note.status) &&
    (!search || [note.text, ...note.history.map(event => event.feedback || '')].some(text => text.toLocaleLowerCase().includes(search))));
  const cards = [];
  if (!notes.length) {
    const blank = node('div', 'empty-notes');
    blank.append(node('strong', '', state.notes.length ? 'No matching notes' : 'No notes yet'),
      node('p', '', state.notes.length ? 'Try another status or search.' : 'Browse the preview, then draw a mark or describe what needs to change.'));
    cards.push(blank);
  }
  for (const note of [...notes].reverse()) {
    const card = node('article', 'note-card');
    card.dataset.id = note.id;
    const meta = node('div', 'note-meta');
    const timestamp = node('time', '', dateLabel(note.created));
    timestamp.dateTime = note.created || '';
    const author = node('span', '', roleName(note.author) + ' · ');
    author.append(timestamp);
    meta.append(author, node('span', 'badge', statusName(note.status)));
    card.append(meta, node('p', '', note.text));
    function button(label, id, click, strong = false) {
      const control = node('button', 'button' + (strong ? ' dark' : ''), label);
      control.type = 'button';
      control.dataset.action = id;
      control.onclick = click;
      return control;
    }
    function compare(title, after) {
      $('compare-title').textContent = title;
      $('compare-note').textContent = note.text;
      comparison($('compare-body'), note, after);
      $('compare-dialog').showModal();
    }
    if (note.before || note.strokes.length || note.after) {
      card.append(button(note.after ? 'Compare snapshots' : 'View snapshot', 'view', () => {
        compare(note.after ? 'Snapshot comparison' : note.before ? 'Before snapshot' : 'Earlier drawing', note.after);
      }));
    }
    if (state.role === 'owner' && note.status === 'open') {
      card.append(button('Mark fixed', 'fixed', event => openAction('fixed', note, event.currentTarget), true));
    }
    if (state.role === 'guest' && note.status === 'fixed' && note.after) {
      card.append(button('Looks good', 'approved', event => openAction('approved', note, event.currentTarget), true),
        button('Needs more work', 'open', event => openAction('open', note, event.currentTarget)));
    }
    if (note.history.length || note.legacy) {
      const details = node('details');
      details.open = openHistory.has(note.id);
      const summary = node('summary', '', 'Activity');
      summary.dataset.action = 'activity';
      const history = node('ol', 'history');
      if (note.legacy) {
        history.append(node('li', '', note.legacyStatus === 'ready' ?
          'Imported from the demo. Attach an after snapshot to request approval.' : 'Imported from the demo without a before snapshot.'));
      }
      for (const event of note.history) {
        const description = event.to === 'fixed' ? 'marked fixed' : event.to === 'open' ? 'requested more work' : 'approved';
        const entry = node('li', '', roleName(event.by) + ' ' + description + ' · ' + dateLabel(event.at));
        if (event.feedback) entry.append(node('p', '', event.feedback));
        if (event.snapshot && event.snapshot.id !== note.after?.id) {
          entry.append(button('View earlier fix', 'history-' + event.snapshot.id, () => compare('Earlier fix', event.snapshot)));
        }
        history.append(entry);
      }
      details.append(summary, history);
      card.append(details);
    }
    cards.push(card);
  }
  const scroll = list.scrollTop;
  list.replaceChildren(...cards);
  list.scrollTop = scroll;
  if (focused && focused !== list) {
    const card = cards.find(item => item.dataset.id === focused.closest('article')?.dataset.id);
    const replacement = [...(card?.querySelectorAll('[data-action]') || [])].find(item => item.dataset.action === focused.dataset.action);
    (replacement || list).focus({ preventScroll: true });
  }
}
for (const button of document.querySelectorAll('[data-filter]')) button.onclick = () => { filter = button.dataset.filter; renderNotes(); };
$('search').addEventListener('input', renderNotes);

let pending = {};
let draftReady = false;
function persist() {
  if (!draftReady) return;
  const text = $('note').value;
  const strokes = preview.draft();
  const hasDraft = text || strokes.length || Object.keys(pending).length;
  try {
    if (hasDraft) sessionStorage.setItem(draftKey, JSON.stringify({ text, strokes, pending: Object.entries(pending) }));
    else sessionStorage.removeItem(draftKey);
    changeText($('draft-status'), hasDraft ? 'Draft kept in this tab' : '');
  } catch {
    changeText($('draft-status'), 'Draft kept until this page closes');
  }
  $('note-length').textContent = text.length + ' / 500';
}
const preview = createPreview({ changed: persist, notify: statusMessage, health: renderPreviewStatus });
function restoreDraft() {
  draftKey = 'scopeshield.draft.' + state.draftId;
  try {
    const saved = JSON.parse(sessionStorage.getItem(draftKey));
    if (saved) {
      $('note').value = saved.text || '';
      pending = Object.fromEntries(saved.pending || []);
      preview.restore(saved.strokes || []);
    }
  } catch {}
  draftReady = true;
  persist();
}
$('note').addEventListener('input', () => { $('note-error').textContent = ''; persist(); });
$('focus-note').onclick = () => $('note').focus();
$('note-form').onsubmit = event => {
  event.preventDefault();
  if (!$('note').value.trim()) return fieldError('note', 'Describe the change before attaching a snapshot.', 'note-error');
  $('note-error').textContent = '';
  openAction('add', null, $('review-note'));
};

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
$('share').onclick = () => {
  $('share-link').value = location.origin + '/r/' + state.guest;
  $('share-hint').textContent = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname) ?
    'This link works on this computer. To invite someone remotely, use a hosted HTTPS notebook.' : '';
  $('share-dialog').showModal();
};
$('copy-link').onclick = () => copy($('share-link'), 'Copied. Share this link privately.', $('share-hint'));
function updateCommand() {
  const port = $('bridge-port').valueAsNumber;
  const valid = Number.isInteger(port) && port >= 1 && port <= 65535;
  $('command').value = valid ? `node -e "fetch(process.argv[3]+'/bridge.js').then(r=>{if(!r.ok)throw Error('Bridge download failed');return r.text()}).then(eval).catch(e=>{console.error(e.message);process.exitCode=1})" -- ${port} ${key} ${location.origin}` : '';
  $('copy-command').disabled = !valid;
  $('setup-hint').textContent = valid ? 'This command contains your developer key. Keep it private.' : 'Enter a port between 1 and 65535.';
}
$('bridge-port').oninput = () => {
  updateCommand();
  if (!$('copy-command').disabled) {
    try { sessionStorage.setItem('scopeshield.port.' + state.draftId, $('bridge-port').value); } catch {}
  }
};
$('copy-command').onclick = () => copy($('command'), 'Command copied. Run it in your terminal.', $('setup-hint'));
$('open-setup').onclick = () => {
  $('bridge-box').open = true;
  $('bridge-box').querySelector('summary').focus();
};

function renderPreviewStatus() {
  const available = !!state?.url && !$('preview').hidden;
  const localIssue = preview.error();
  changeText($('preview-status'), !available ? (state?.local ? 'Bridge offline' : 'Preview unavailable') :
    localIssue ? 'Local site unavailable' : !preview.isReady() ? 'Opening preview…' : state.local ? 'Bridge connected' : 'Live URL preview');
  $('preview-dot').dataset.online = String(available && preview.isReady() && !localIssue);
}

function render(next) {
  const previous = state;
  state = next;
  $('project-title').textContent = state.name;
  $('project-title').title = state.name;
  $('role-label').textContent = roleName(state.role);
  $('project').hidden = false;
  $('share').hidden = state.role !== 'owner';
  document.title = state.name + ' · ScopeShield';
  if (!previous) {
    $('review-context').textContent = state.role === 'owner' ? 'Respond to feedback and send fixes for approval.' : 'Add feedback and check fixes here.';
    $('help-copy').textContent = state.local ?
      'Keep the local site and bridge running. If the preview shows a port error, start the site on that port and reload the preview. Sites that need cookies, storage, live-reload sockets, or streaming may work differently.' :
      'A site can block embedding or sign-in inside a preview. If the frame is blank, use Open site, take a screenshot, and choose the image when you add a note.';
    $('bridge-box').hidden = !(state.local && state.role === 'owner');
    if (!$('bridge-box').hidden) {
      let lastPort;
      try { lastPort = sessionStorage.getItem('scopeshield.port.' + state.draftId); } catch {}
      $('bridge-port').value = lastPort || state.port || 8000;
      updateCommand();
    }
  }
  let url = '';
  try {
    if (state.local || (new URL(state.url).protocol === 'https:' && new URL(state.url).origin !== location.origin)) url = state.url;
  } catch {}
  if (!previous || previous.url !== state.url) {
    $('preview-empty').hidden = !!url;
    $('preview-empty-title').textContent = state.local ? 'Local preview is offline' : 'Preview unavailable';
    $('preview-empty-text').textContent = state.local ?
      (state.role === 'owner' ? 'Start your local site and run the bridge command. Notes are still available.' :
        'The developer needs to reconnect the local project. You can still review saved notes.') :
      'Start a new review with the public HTTPS address of the website.';
    $('open-setup').hidden = !!url || $('bridge-box').hidden;
    if (!$('bridge-box').hidden && !url) $('bridge-box').open = true;
    if (url && !previous?.url) $('bridge-box').open = false;
    $('open-preview').hidden = !url;
    if (url) $('open-preview').href = url;
    else $('open-preview').removeAttribute('href');
    $('refresh').disabled = !url;
    $('viewport-size').disabled = !url;
    preview.setSource(url, state.local);
    renderPreviewStatus();
  }
  if (!previous || JSON.stringify(previous.notes) !== JSON.stringify(state.notes)) renderNotes();
  watchActionVersion();
}

let socket, reconnect, retrySync, refreshing = false, queued = false, terminated = false, wait = 800;
function connection(text, online = false) {
  $('connection').hidden = false;
  $('connection').dataset.online = String(online);
  changeText($('connection'), text);
}
function sessionMessage(title, message, retry) {
  $('session-message').hidden = false;
  $('session-title').textContent = title;
  $('session-detail').textContent = message;
  $('retry-session').hidden = !retry;
  $('home-link').hidden = retry;
}
async function refreshState() {
  if (terminated) return;
  if (refreshing) { queued = true; return; }
  refreshing = true;
  clearTimeout(retrySync);
  try {
    const next = await api(reviewApi);
    if (!['owner', 'guest'].includes(next.role)) throw Error('The notebook returned an unexpected response.');
    const initializing = !state;
    $('session-message').hidden = true;
    $('workspace').hidden = false;
    render(next);
    if (initializing) restoreDraft();
    const live = socket?.readyState === WebSocket.OPEN;
    connection(live ? 'Live' : navigator.onLine ? 'Connecting' : 'Offline', live);
  } catch (error) {
    if (error.status === 404) {
      terminated = true;
      socket?.close();
      $('workspace').hidden = true;
      $('connection').hidden = true;
      sessionMessage('Review link unavailable', 'Check the full link with the person who shared it.', false);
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
function connect() {
  if (terminated || (socket && socket.readyState <= WebSocket.OPEN)) return;
  clearTimeout(reconnect);
  if (state) refreshState();
  const url = new URL(root + '/live', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('key', key);
  socket = new WebSocket(url);
  socket.onmessage = event => {
    if (event.data === '{"type":"ready"}') wait = 800;
    refreshState();
  };
  socket.onclose = () => {
    if (terminated) return;
    connection('Reconnecting');
    reconnect = setTimeout(connect, wait);
    wait = Math.min(wait * 2, 12000);
  };
}
$('retry-session').onclick = () => { refreshState(); connect(); };
function startReview() {
  if (!key) return;
  $('home').hidden = true;
  sessionMessage('Opening your review…', 'Loading the preview and saved notes.', true);
  $('retry-session').hidden = true;
  refreshState();
  connect();
  window.addEventListener('online', () => { refreshState(); connect(); });
  window.addEventListener('offline', () => connection('Offline'));
}
