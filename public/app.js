const $ = id => document.getElementById(id);
const root = '/__sitenote_notebook';
const reviewRoute = /^\/(owner|r)\/([^/]+)\/?$/.exec(location.pathname);
const key = reviewRoute?.[2];
const localSnapshots = import('./local-snapshots.js');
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
async function api(path, body, method = 'POST') {
  let response;
  try {
    response = await fetch(root + path, body ? {
      method, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(20000)
    } : { signal: AbortSignal.timeout(10000) });
  } catch {
    throw Error('The notebook could not be reached. Check your connection and try again.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(Error(data.error || 'SiteNote could not complete this request. Try again.'), { status: response.status, note: data.note });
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
function updateCreateButton() {
  $('create-button').firstChild.textContent = $('create').elements.mode.value === 'solo' ? 'Open Flight Deck' : 'Create client review';
}
$('create').addEventListener('change', event => {
  if (event.target.name === 'source') updateSource();
  if (event.target.name === 'mode' && !$('create-button').disabled) updateCreateButton();
});
updateCreateButton();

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
  const mode = $('create').elements.mode.value;
  const details = { name, source, mode, ...(source === 'url' ? { url } : { port }) };
  const signature = JSON.stringify(details);
  if (createRequest?.signature !== signature) createRequest = { signature, operationId: newId() };
  const button = $('create-button');
  button.disabled = true;
  $('create-error').textContent = '';
  button.firstChild.textContent = 'Creating notebook…';
  try {
    const result = await api('/api/sessions', { ...details, operationId: createRequest.operationId });
    location.assign('/owner/' + result.owner);
  } catch (error) {
    $('create-error').textContent = error.message;
    button.disabled = false;
    updateCreateButton();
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
function snapshotFigure(label, snapshot, { strokes = [], text, textPosition, textAnnotations, viewport } = {}) {
  const labels = textAnnotations?.length ? textAnnotations : textPosition ? [{ text, position: textPosition }] : [];
  const hasMarkup = strokes.some(stroke => stroke.points?.length) || labels.length > 0;
  if (!snapshot && !hasMarkup) return node('p', 'hint snapshot-notice', 'No snapshot was saved for this view.');

  const figure = node('figure', 'snapshot');
  figure.append(node('figcaption', '', snapshot ? `${label} · ${snapshot.viewport.width} × ${snapshot.viewport.height}` : label));
  const notice = node('p', 'hint snapshot-notice', snapshot ? 'Snapshot is unavailable.' : 'No snapshot was saved for this view.');
  figure.append(notice);
  const container = node('div', 'snapshot-image');
  const { width, height } = snapshot || viewport || { width: 900, height: 550 };
  container.style.width = `min(100%, ${width}px, calc(${snapshot?.blob || snapshot?.url ? 44 : 55}dvh * ${width / height}))`;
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
    container.style.width = `min(100%, 340px, calc(180px * ${width / height}))`;
    figure.append(container);
  }
  if (!snapshot) showSketch();
  if (snapshot) {
    notice.hidden = true;
    localSnapshots.then(async storage => {
      const cachedId = snapshot.bytes && state?.roomId ? state.roomId + '/' + snapshot.id : snapshot.id;
      let blob = snapshot.blob || snapshot.url ? storage.imageBlob(snapshot) : await storage.loadSnapshot(cachedId);
      if (!blob && state?.roomId) {
        const response = await fetch(root + '/api/rooms/' + encodeURIComponent(state.roomId) +
          '/snapshots/' + encodeURIComponent(snapshot.id), {
          headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(10000)
        });
        if (response.ok && response.headers.get('Content-Type') === 'image/webp') {
          blob = await response.blob();
          void storage.cacheSnapshot(cachedId, blob);
        }
      }
      if (!blob) throw Error('Snapshot unavailable.');
      const image = node('img');
      image.alt = label + (hasMarkup ? ', with reviewer annotations' : '');
      image.width = width;
      image.height = height;
      const url = URL.createObjectURL(blob);
      try {
        image.src = url;
        await image.decode();
        if (!figure.isConnected) return;
        container.prepend(image);
        if (!container.isConnected) figure.append(container);
        if (snapshot.id) {
          const download = node('button', 'button', 'Download WebP');
          download.type = 'button';
          download.setAttribute('aria-label', 'Download ' + label.toLowerCase() + ' WebP');
          download.onclick = () => storage.downloadSnapshot(blob, snapshot.id);
          figure.append(download);
        }
      } finally { URL.revokeObjectURL(url); }
    }).catch(() => {
      if (!figure.isConnected) return;
      notice.hidden = false;
      if (!hasMarkup) return figure.replaceWith(notice);
      showSketch();
    });
  }
  return figure;
}
function comparison(container, note, after = note.after) {
  container.replaceChildren(snapshotFigure('Before', note.before, note));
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
  $('notes-count').textContent = state.notes.length;
  $('notes-count').hidden = !state.notes.length;
  $('search').hidden = state.notes.length < 5 && !$('search').value;
  for (const button of document.querySelectorAll('[data-filter]')) button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
  const search = $('search').value.trim().toLocaleLowerCase();
  const notes = state.notes.filter(note => (filter === 'all' || filter === note.status) &&
    (!search || [note.text, ...(note.textAnnotations || []).map(label => label.text),
      ...note.history.map(event => event.feedback || '')].some(text => text.toLocaleLowerCase().includes(search))));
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
    if (!note.before && !note.legacy) card.append(node('p', 'hint', 'No before snapshot'));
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
      $('compare-title').textContent = title;
      $('compare-note').textContent = note.text;
      comparison($('compare-body'), note, after);
      dialog.showModal();
    }
    const hasMarkup = note.strokes.length || labels.length || note.textPosition;
    card.append(button(note.after ? 'Compare snapshots' : note.before ? 'View snapshot' : hasMarkup ? 'View markup' : 'View note', 'view', () => {
      compare(note.after ? 'Snapshot comparison' : note.before ? 'Before snapshot' : hasMarkup ? 'Saved markup' : 'Review note', note.after);
    }));
    if (state.local && markupTarget(note)) {
      card.append(button('Show on site', 'jump', () => jumpToMarkup('note:' + note.id, note)));
    }
    if (state.role === 'owner') {
      card.append(button('Send to AI', 'ai', event => queueAiNote(note, event.currentTarget)));
      card.append(button('Delete note', 'delete', event => deleteNote(note, event.currentTarget)));
      card.append(node('p', 'hint', note.aiAcceptedAt ? 'Accepted by OpenCode' : note.aiRequestedAt ? 'Queued in MCP' : 'Saved'));
    }
    if (state.role === 'owner' && (note.status === 'open' || (note.status === 'fixed' && !note.after))) {
      card.append(button(note.status === 'fixed' ? 'Attach after snapshot' : 'Mark fixed', 'fixed',
        event => openAction('fixed', note, event.currentTarget), true));
    }
    if (note.status === 'fixed' && !note.after) card.append(node('p', 'hint', 'Waiting for an after snapshot before approval.'));
    if ((state.role === 'guest' || state.mode === 'solo') && note.status === 'fixed') {
      if (note.after) card.append(button('Looks good', 'approved', event => openAction('approved', note, event.currentTarget), true));
      card.append(button('Needs more work', 'open', event => openAction('open', note, event.currentTarget)));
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
  queueLiveDraft();
  const text = $('note').value;
  const annotations = preview.draftAnnotations();
  const hiddenNotes = preview.hiddenNotes();
  const hasDraft = text || annotations.length || Object.keys(pending).length;
  try {
    if (hasDraft || hiddenNotes.length) sessionStorage.setItem(draftKey, JSON.stringify({ text, annotations, hiddenNotes, pending: Object.entries(pending).map(([name, draft]) => {
      if (!draft.snapshot?.data) return [name, draft];
      const { data, ...snapshot } = draft.snapshot;
      return [name, { ...draft, snapshot }];
    }) }));
    else sessionStorage.removeItem(draftKey);
    changeText($('draft-status'), hasDraft ? 'Draft kept in this tab' : '');
  } catch {
    changeText($('draft-status'), 'Draft kept until this page closes');
  }
  $('note-length').textContent = text.length + ' / 500';
}
const preview = createPreview({
  changed: persist, moved: queueLiveDraft, resized: () => { queueLiveDraft(); renderLiveDrafts(); },
  notify: statusMessage, health: renderPreviewStatus, editingText: () => setNotesOpen(false), liveChanged: renderLiveDrafts
});
function restoreDraft() {
  draftKey = 'scopeshield.draft.' + state.draftId;
  try {
    const saved = JSON.parse(sessionStorage.getItem(draftKey));
    if (saved) {
      setDraftText(saved.text || '');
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
function draftNoteText() {
  return $('note').value.trim() || preview.textAnnotations().map(label => label.text).join('\n').slice(0, 500).trim();
}
$('note').addEventListener('input', () => {
  $('note-error').textContent = '';
  persist();
});

function setNotesOpen(open) {
  $('review-panel').hidden = !open;
  $('toggle-notes').setAttribute('aria-expanded', String(open));
}
$('toggle-notes').onclick = () => {
  const open = $('review-panel').hidden;
  setNotesOpen(open);
  if (open) $('close-notes').focus();
};
function closeNotes() {
  setNotesOpen(false);
  const addNote = $('quick-attach').hidden ? $('focus-note') : $('quick-attach');
  (previewFullscreen() ? addNote : $('toggle-notes')).focus();
}
$('close-notes').onclick = closeNotes;
$('review-panel').addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); closeNotes(); }
});
$('focus-note').onclick = () => {
  primeBeforeSnapshot();
  setNotesOpen(true);
  $('note').focus({ preventScroll: true });
};
function startNote(opener, manual = false) {
  if (!draftNoteText()) {
    const message = 'Describe the change before sending the note.';
    if (opener === $('quick-attach')) {
      $('text-mode').click();
      return statusMessage(message);
    }
    return fieldError('note', message, 'note-error');
  }
  $('note-error').textContent = '';
  openAction('add', null, opener, { automatic: !manual });
}
$('quick-attach').onclick = () => startNote($('quick-attach'));
$('attach-note-image').onclick = () => startNote($('attach-note-image'), true);
$('send-note-to-ai').onclick = event => {
  if (draftNoteText()) return startNote(event.currentTarget);
  const visible = preview.captureIds();
  if (visible.strokes.length || visible.labels.length) {
    return openAction('add', null, event.currentTarget, { automatic: true, text: 'Review the marked area.' });
  }
  if (preview.hasDraft()) {
    return statusMessage('Bring your draft marks into view before sending them.');
  }
  const latest = state.notes.at(-1);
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
async function togglePreviewFullscreen() {
  if (switchingFullscreen || $('workspace').hidden || document.querySelector('dialog[open]')) return;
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
  if ($('workspace').hidden || event.defaultPrevented || event.isComposing ||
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
  if (!confirm('Delete this note, its activity history, and its snapshots?')) return;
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
let changingClientAccess = false;
function renderClientAccess() {
  const expired = state.guestExpiresAt && Date.now() >= state.guestExpiresAt;
  const active = !!state.guest && !expired;
  $('client-access-description').textContent = active ? 'Anyone with this client link can add feedback and approve fixes.' :
    expired ? 'This client link has expired. Create a new link to restore access.' :
      'Client access is off. Create a new link when you’re ready to invite a client again.';
  if (active && state.guestExpiresAt) $('client-access-description').textContent +=
    ' Expires ' + new Date(state.guestExpiresAt).toLocaleString() + '.';
  $('share-link').value = active ? location.origin + '/r/' + state.guest : '';
  for (const id of ['client-link-fields', 'copy-link', 'end-client-access']) $(id).hidden = !active;
  $('new-client-link').hidden = active;
  $('invite-expiry-field').hidden = active;
  $('widget-setup').hidden = !(active && state.widgetId);
  if (!$('widget-setup').hidden) {
    const launch = new URL(state.url);
    const invite = new URLSearchParams({ sitenote: state.guest });
    if (launch.hash) invite.set('route', launch.hash.slice(1));
    launch.hash = invite.toString();
    $('widget-link').value = launch.href;
    $('widget-tag').value = '<script src="' + location.origin + '/sitenote-widget.js" data-review="' + state.widgetId + '"></' + 'script>';
  } else {
    $('widget-link').value = '';
    $('widget-tag').value = '';
  }
  $('confirm-client-access').hidden = true;
  $('client-access-actions').hidden = false;
}
$('share').onclick = () => {
  renderClientAccess();
  $('share-hint').textContent = state.guest && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname) ?
    'This localhost link works on this computer. Use a hosted HTTPS notebook to invite someone remotely.' : '';
  $('share-dialog').showModal();
};
$('copy-link').onclick = () => copy($('share-link'), 'Copied. Share this link privately.', $('share-hint'));
$('copy-widget-link').onclick = () => copy($('widget-link'), 'Copied widget link. Share it privately.', $('share-hint'));
$('end-client-access').onclick = () => {
  $('client-access-actions').hidden = true;
  $('confirm-client-access').hidden = false;
  $('cancel-end-client').focus();
};
$('cancel-end-client').onclick = () => { renderClientAccess(); $('end-client-access').focus(); };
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
    changeText($('share-hint'), result.guest ? 'New client link ready.' : 'Client access ended.');
    (result.guest ? $('copy-link') : $('new-client-link')).focus();
  } catch (error) {
    changeText($('share-hint'), error.message);
  } finally {
    changingClientAccess = button.disabled = false;
    refreshState();
  }
}
$('confirm-end-client').onclick = event => changeClientAccess('end', event.currentTarget);
$('new-client-link').onclick = event => changeClientAccess('invite', event.currentTarget);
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
$('copy-mcp-config').onclick = () => copy($('mcp-config'), 'Config copied. Keep it private.', $('mcp-config-status'));

function updateMcpConfig() {
  const endpoint = new URL('/mcp', location.origin);
  endpoint.searchParams.set('token', key);
  const url = endpoint.href;
  $('mcp-config').value = $('mcp-format').value === 'json' ?
    JSON.stringify({ mcpServers: { sitenote: { url } } }, null, 2) :
    '[mcp_servers.sitenote]\nurl = ' + JSON.stringify(url);
}
$('mcp-format').onchange = updateMcpConfig;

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
  try {
    const response = await fetch(packetPath + (version ? '?version=' + version : ''), { signal: AbortSignal.timeout(90000) });
    if (response.status === 204) return;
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
    if (!version || $('auto-packet').checked) retry.click();
  } catch (error) {
    dismissPacket();
    retry.href = '#download-packet';
    retry.removeAttribute('download');
    retry.onclick = event => { event.preventDefault(); downloadPacket(); };
    changeText($('packet-message'), error.message || 'The feedback packet could not be downloaded. Try again.');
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
  setNotesOpen(true);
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
  const shown = preview.shownNote();
  if (shown && !state.notes.some(note => 'note:' + note.id === shown &&
      previous?.notes.some(item => item.id === note.id && item.status === note.status))) preview.showNote(undefined);
  $('project-title').textContent = state.name;
  $('project-title').title = state.name;
  $('role-label').textContent = state.mode === 'solo' ? 'Flight Deck' : roleName(state.role);
  $('project').hidden = false;
  $('share').hidden = state.role !== 'owner' || state.mode === 'solo';
  if (state.role === 'owner' && (previous?.guest !== state.guest ||
      previous?.guestExpiresAt !== state.guestExpiresAt) && $('share-dialog').open) renderClientAccess();
  $('packet-empty-hint').hidden = state.role !== 'owner';
  document.title = state.name + ' · SiteNote';
  if (!previous) {
    const developer = state.role === 'owner';
    $('send-note-to-ai').hidden = !developer;
    $('send-snapshot-hint').hidden = !state.local;
    $('auto-packet-control').hidden = !developer || state.mode === 'solo';
    for (const id of ['download-packet', 'mcp-setup']) $(id).hidden = !developer;
    if (developer) {
      $('download-mcp-launcher').href = root + reviewApi + '/mcp-launcher';
      updateMcpConfig();
      try { $('auto-packet').checked = localStorage.getItem(packetPreference()) !== 'false'; } catch {}
      startPendingPacket();
    }
    $('review-context').textContent = state.mode === 'solo' ?
      'Use Send to AI to hand off a note, then verify fixes here when they’re ready.' :
      state.role === 'owner' ? 'Respond to feedback and send fixes for approval.' : 'Add feedback and check fixes here.';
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
  renderLiveDrafts();
  watchActionVersion();
}

let socket, reconnect, retrySync, refreshing = false, queued = false, terminated = false, wait = 800;
let draftTimer, lastLiveDraft = 'null', liveReady = false;
const liveDrafts = new Map();
let preferredMarkup, draftCardsSignature;

function markupTarget(item) {
  return [...item.strokes, ...(item.textAnnotations || [])].find(mark => mark.witness?.page && mark.witness.context)?.witness;
}

function jumpToMarkup(id, item) {
  if (!preview.focusTarget(markupTarget(item))) return statusMessage('Connect the local preview to jump to this markup.');
  preferredMarkup = id;
  preview.showNote(id.startsWith('note:') ? id : undefined);
  const notesWereOpen = !$('review-panel').hidden;
  setNotesOpen(false);
  preview.setMode('browse');
  if (notesWereOpen && id.startsWith('note:')) $('browse').focus({ preventScroll: true });
  renderLiveDrafts();
}

function queueLiveDraft() {
  if (!draftReady || state?.role !== 'guest' || !liveReady || draftTimer) return;
  draftTimer = setTimeout(() => {
    draftTimer = undefined;
    if (!liveReady || socket?.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 128 * 1024) return queueLiveDraft();
    const viewport = preview.viewport();
    if (!viewport.width || !viewport.height) return;
    const strokes = preview.liveStrokes();
    const textAnnotations = preview.textAnnotations(true).filter(item => item.witness || preview.isReady());
    const text = $('note').value.trim();
    const draft = strokes.length || textAnnotations.length || text ? { viewport, strokes, textAnnotations, text } : null;
    const serialized = JSON.stringify(draft);
    if (serialized === lastLiveDraft) return;
    socket.send('{"type":"draft","draft":' + serialized + '}');
    lastLiveDraft = serialized;
  }, 80);
}

function renderLiveDrafts() {
  const region = $('live-drafts');
  const own = preview.viewport();
  const planes = [], cards = [];
  const drafts = [...liveDrafts].map(([id, item]) => ({ id: 'draft:' + id, item, live: true }));
  const shown = preview.shownNote();
  const hidden = new Set(preview.hiddenNotes());
  const localPage = preview.localPage();
  const saved = (state?.local && localPage ? state.notes : []).flatMap(item => {
    const id = 'note:' + item.id;
    if (hidden.has(id) || (item.status !== 'open' && id !== shown)) return [];
    const marks = [...item.strokes, ...(item.textAnnotations || [])];
    return marks.some(mark => mark.witness?.page === localPage && mark.witness.context) ? [{ id, item }] : [];
  });
  const groups = [...drafts, ...saved];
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
  const matched = preview.checkLiveTargets(targets);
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
  for (const { id, live, item } of groups) {
    const { strokes: originalStrokes, textAnnotations: originalLabels = [] } = item;
    const projectedStrokes = originalStrokes.map((mark, index) => project(mark, matched.get(id + ':s:' + index)));
    const projectedLabels = originalLabels.map((mark, index) => project(mark, matched.get(id + ':t:' + index)));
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
  changeText(context, state?.local ? 'Marks appear on the site when their target is visible.' : 'Client sketch from their preview.');
  const signature = JSON.stringify(cards);
  if (draftCardsSignature === signature) return;
  draftCardsSignature = signature;
  const focused = document.activeElement?.dataset.draftJump;
  const list = $('live-draft-notes');
  list.replaceChildren(...cards.map(({ id, item, strokes, labels }) => {
    const card = node('div', 'live-draft-card');
    const canJump = state?.local && markupTarget(item);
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
  changeText($('connection'), text);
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
function showReviewUnavailable(ended = false) {
  if (terminated) return;
  terminated = true;
  liveReady = false;
  clearTimeout(draftTimer);
  clearTimeout(retrySync);
  clearTimeout(reconnect);
  socket?.close();
  preview.setSource('', state?.local ?? false);
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  if (previewFullscreen()) {
    showPreviewFullscreen(false);
    if (nativeFullscreen && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  $('workspace').hidden = true;
  $('connection').hidden = true;
  sessionMessage(ended ? 'Client access ended' : 'Review link unavailable', ended ?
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
    if (initializing && next.role === 'guest') showPreviewFullscreen(true);
    if (initializing) restoreDraft();
    const live = socket?.readyState === WebSocket.OPEN;
    connection(live ? 'Live' : navigator.onLine ? 'Connecting' : 'Offline', live);
  } catch (error) {
    if (terminated) return;
    if (error.status === 404) {
      showReviewUnavailable();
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
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.type === 'client_disconnected_packet_ready') {
      if (reviewRoute[1] === 'owner') downloadPacket(message.version);
      return;
    }
    if (message.type === 'draft') {
      if (message.draft) liveDrafts.set(message.id, message.draft);
      else liveDrafts.delete(message.id);
      renderLiveDrafts();
      return;
    }
    if (message.type === 'ready') {
      wait = 800;
      liveReady = true;
      lastLiveDraft = 'null';
      queueLiveDraft();
    }
    if (message.type === 'ready' || message.type === 'changed') refreshState();
  };
  socket.onclose = event => {
    liveReady = false;
    clearTimeout(draftTimer);
    draftTimer = undefined;
    if (liveDrafts.size) {
      liveDrafts.clear();
      renderLiveDrafts();
    }
    if (terminated) return;
    if (event.code === 4003) return showReviewUnavailable(true);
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
