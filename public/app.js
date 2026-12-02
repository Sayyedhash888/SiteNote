const $ = id => document.getElementById(id);
const root = '/__sitenote_notebook';
const reviewRoute = /^\/(owner|r)\/([^/]+)\/?$/.exec(location.pathname);
const key = reviewRoute?.[2];
const localSnapshots = import('./local-snapshots.js');
const reviewApi = '/api/session/' + encodeURIComponent(key || '');
let draftKey, clientReview;
let state, filter = 'all', toastTimer, createRequest;
let guestName = '';
try { guestName = localStorage.getItem('sitenote.guestName.v1') || ''; } catch {}
let unreadReplies = false;
function identity() { return guestName || 'Client'; }
function renderIdentity(edit = false) {
  $('identity-name').textContent = identity();
  $('identity-initial').textContent = identity().charAt(0).toUpperCase();
  $('identity-banner').hidden = !!guestName && !edit;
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
  if (guestName) $('close-notes').focus({ preventScroll: true });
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
    response = await fetch(root + path, body ? {
      method, headers: { 'Content-Type': 'application/json' },
      body: json, signal: AbortSignal.timeout(20000),
      ...(keepalive && new Blob([json]).size <= 60 * 1024 ? { keepalive: true } : {})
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
  const source = $('create').elements.source.value;
  $('url-fields').hidden = source !== 'url';
  $('local-fields').hidden = source !== 'local';
  $('url').required = source === 'url';
  $('port').required = source === 'local';
  $('file-hint').hidden = source !== 'file';
  for (const id of ['url', 'port']) $(id).removeAttribute('aria-invalid');
  $('create-error').textContent = '';
}
function updateCreateButton() {
  $('create-button').firstChild.textContent = $('create').elements.mode.value === 'solo' ? 'Open Flight Deck' : 'Create client review';
}
$('create').addEventListener('change', event => {
  if (event.target.name === 'source') updateSource();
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

$('create').onsubmit = async event => {
  event.preventDefault();
  if ($('create-button').disabled) return;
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
  const details = { name, source, mode };
  if (source === 'url') details.url = url;
  if (source === 'local') details.port = port;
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
function snapshotFigure(label, snapshot, { strokes = [], text, textPosition, textAnnotations, viewport, thumbnail = false } = {}) {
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
    if (!container.querySelector('.snapshot-sketch-content')) {
      const content = node('div', 'snapshot-sketch-content');
      content.append(...container.childNodes);
      container.append(content);
    }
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
function renderNotes() {
  const list = $('notes');
  if (thumbnailObserver) thumbnailObserver.disconnect();
  const existingThumbs = new Map([...list.querySelectorAll('.snapshot-thumb')].map(thumb => [thumb.closest('article').dataset.id, thumb]));
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  const selection = focused?.matches('.reply-input') ? [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] : null;
  const noteIds = new Set(state.notes.map(note => note.id));
  for (const id of replyDrafts.keys()) if (!noteIds.has(id)) replyDrafts.delete(id);
  const expanded = new Set([...list.querySelectorAll('details[open]')].map(item => item.closest('article').dataset.id + ':' + item.className));
  $('count').textContent = state.notes.length;
  $('notes-count').textContent = state.notes.length;
  $('notes-count').hidden = !state.notes.length;
  $('client-notes-count').textContent = state.notes.length;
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
    (!search || [note.text, note.author, ...(note.textAnnotations || []).map(label => label.text),
      ...(note.replies || []).flatMap(reply => [reply.text, reply.author]),
      ...note.history.flatMap(event => [event.feedback, event.summary, event.reviewerName])].some(text => text?.toLocaleLowerCase().includes(search))));
  changeText($('result-count'), notes.length + (notes.length === 1 ? ' note' : ' notes') + ' shown');
  const cards = [];
  if (!notes.length) {
    const blank = node('div', 'empty-notes');
    blank.append(node('strong', '', state.notes.length ? 'No matching notes' : 'No notes yet'),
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
  for (const note of [...notes].reverse()) {
    const card = node('article', 'note-card');
    card.dataset.id = note.id;
    card.dataset.status = note.status;
    card.classList.toggle('selected-markup', preferredMarkup === 'note:' + note.id);
    card.addEventListener('click', () => {
      preferredMarkup = 'note:' + note.id;
      for (const other of list.querySelectorAll('.note-card')) other.classList.toggle('selected-markup', other === card);
      renderLiveDrafts();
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
      comparison($('compare-body'), note, after);
      dialog.showModal();
      renderLiveDrafts();
    }
    const hasMarkup = note.strokes.length || labels.length || note.textPosition;
    if (note.before || note.after || hasMarkup) {
      const title = note.after ? 'Snapshot comparison' : note.before ? 'Before snapshot' : 'Saved markup';
      const view = button(note.after ? 'Compare snapshots' : note.before ? 'View snapshot' : 'View markup', 'view',
        () => compare(title, note.after));
      if (state.role === 'owner' && note.before) {
        const thumb = existingThumbs.get(note.id) || node('div', 'snapshot-thumb');
        if (!thumb.hasChildNodes()) {
          const load = () => thumb.replaceChildren(snapshotFigure('Before', note.before, { ...note, thumbnail: true }));
          if (thumbnailObserver) {
            pendingThumbnails.set(thumb, load);
            thumbnailObserver.observe(thumb);
          } else load();
        }
        thumb.onclick = () => view.click();
        card.append(thumb);
      }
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
      thread.append(replyComposer(note.id));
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
$('search').addEventListener('input', renderNotes);

let pending = {};
let draftReady = false, persistTimer;
function persist(typing = false) {
  if (!draftReady) return;
  queueLiveDraft();
  if (typing === true) {
    clientReview?.update();
    clearTimeout(persistTimer);
    persistTimer = setTimeout(persist, 400);
    return;
  }
  clearTimeout(persistTimer);
  persistTimer = undefined;
  const text = $('note').value;
  const annotations = preview.draftAnnotations().filter(mark => clientReview?.includesInDraft(mark) ?? true);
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
  clientReview?.update();
}
window.addEventListener('pagehide', () => { if (persistTimer) persist(); });
const preview = createPreview({
  changed: persist, moved: queueLiveDraft, resized: () => { queueLiveDraft(); renderLiveDrafts(); },
  notify: statusMessage, health: renderPreviewStatus, editingText: () => setNotesOpen(false), liveChanged: renderLiveDrafts,
  clientMark: id => clientReview?.mark(id), clientBrowse: () => clientReview?.browse()
});
function restoreDraft() {
  draftKey = 'scopeshield.draft.' + state.draftId;
  try {
    const saved = JSON.parse(sessionStorage.getItem(draftKey));
    if (saved) {
      if (clientReview && saved.text?.trim() && Array.isArray(saved.annotations)) {
        saved.annotations.push({ type: 'text', id: newId(), text: saved.text.trim(), x: .5, y: .5 });
      } else if (!clientReview) setDraftText(saved.text || '');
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

let notesOpener, clientSheet;
function syncClientSheet() {
  const panel = $('review-panel');
  const modal = !!clientSheet?.matches && !panel.hidden;
  $('client-notes-backdrop').hidden = !modal;
  for (const element of document.querySelectorAll('#preview-wrap, #client-controls, .preview-toolbar, .preview-tools, .top, .skip-link, #packet-banner')) element.inert = modal;
  document.body.classList.toggle('notes-modal', modal);
  if (modal && !panel.contains(document.activeElement) && !document.querySelector('dialog[open]')) $('close-notes').focus({ preventScroll: true });
  if (modal) {
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
  } else {
    panel.removeAttribute('role');
    panel.removeAttribute('aria-modal');
  }
}

function startNotesLayout() {
  clientSheet = matchMedia(state.role === 'owner' ? '(max-width: 800px)' : '(max-width: 479px), (max-width: 767px) and (orientation: portrait)');
  if (clientSheet.addEventListener) clientSheet.addEventListener('change', syncClientSheet);
  else clientSheet.addListener(syncClientSheet);
  const viewport = window.visualViewport;
  if (!viewport) return;
  function fitKeyboard() {
    const { height, offsetTop, scale } = viewport;
    const keyboard = Math.abs(scale - 1) < .02 && document.documentElement.clientHeight - height > 120;
    const bottom = keyboard ? Math.max(0, document.documentElement.clientHeight - height - offsetTop) : 0;
    document.body.classList.toggle('client-keyboard', keyboard);
    document.body.style.setProperty('--client-keyboard-bottom', Math.round(bottom) + 'px');
    document.body.style.setProperty('--client-keyboard-top', (keyboard ? Math.max(0, Math.round(offsetTop)) : 0) + 'px');
  }
  viewport.addEventListener('resize', fitKeyboard);
  viewport.addEventListener('scroll', fitKeyboard);
  fitKeyboard();
}

function setNotesOpen(open, opener) {
  const panel = $('review-panel');
  if (open && panel.hidden) notesOpener = opener;
  panel.hidden = !open;
  if (clientSheet) syncClientSheet();
  if (open) { unreadReplies = false; $('client-notes').classList.remove('unread'); }
  $('toggle-notes').setAttribute('aria-expanded', String(open));
  $('client-notes').setAttribute('aria-expanded', String(open));
}
$('client-notes').onclick = $('toggle-notes').onclick = event => {
  const open = $('review-panel').hidden;
  setNotesOpen(open, event.currentTarget);
  if (open) $('close-notes').focus({ preventScroll: true });
};
function closeNotes() {
  setNotesOpen(false);
  const addNote = $('quick-attach').hidden ? $('focus-note') : $('quick-attach');
  const fallback = clientReview ? $('client-notes') : previewFullscreen() ? addNote : $('toggle-notes');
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
  primeBeforeSnapshot();
  setNotesOpen(true, event.currentTarget);
  $('note').focus();
};
function startNote(opener, manual = false) {
  if (clientReview) return;
  if (!draftNoteText()) {
    if (preview.captureIds().strokes.length) return openAction('add', null, opener, { automatic: !manual, text: 'Review the marked area.' });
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
async function togglePreviewFullscreen() {
  if (clientReview || switchingFullscreen || $('workspace').hidden || document.querySelector('dialog[open]')) return;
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
  if (clientReview || $('workspace').hidden || event.defaultPrevented || event.isComposing ||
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
let changingClientAccess = false;
function renderClientAccess() {
  const expired = state.guestExpiresAt && Date.now() >= state.guestExpiresAt;
  const active = !!state.guest && !expired;
  $('copy-update').hidden = !active;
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
$('compare-dialog').addEventListener('close', renderLiveDrafts);
$('compare-dialog').addEventListener('click', event => { if (event.target === $('compare-dialog')) $('compare-dialog').close(); });
$('copy-update').onclick = async () => {
  const message = formatReviewUpdate(state, location.origin);
  try { await navigator.clipboard.writeText(message); $('copy-update').textContent = 'Copied'; setTimeout(() => { $('copy-update').textContent = 'Copy review update'; }, 2000); } catch { changeText($('share-hint'), 'Could not copy the update. You can still select and copy the client link.'); }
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
function updateCommand(event) {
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
  const fetchBridge = "if(Number(process.versions.node.split('.')[0])<22||typeof fetch==='undefined'){console.error('SiteNote requires Node.js 22 or newer. Install it and retry.');process.exit(1)}fetch(process.argv.at(-1)+'/bridge.js').then(r=>{if(r.ok===false)throw Error('HTTP '+r.status);return r.text()}).then(eval).catch(e=>{console.error('Bridge download failed: '+e.message+'. Check the notebook URL and network, then retry.');process.exitCode=1})";
  // Keep path text out of shell syntax on Windows, macOS, and Linux.
  const encoded = fileMode && !picker ? btoa(Array.from(new TextEncoder().encode(filePath), byte => String.fromCharCode(byte)).join('')) : '';
  const decode = encoded ? "process.argv[2]=Buffer.from(process.argv[2],'base64').toString();" : '';
  const source = fileMode ? mode + (encoded ? ' ' + encoded : '') : port;
  $('command').value = valid ? `node -e "${decode}${fetchBridge}" -- ${source} ${key} "${location.origin}"` : '';
  $('copy-command').disabled = !valid;
  $('setup-hint').textContent = valid ? 'This command contains your developer key. Keep it private.' :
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
    const response = await fetch(packetPath + (version ? '?version=' + version : ''), { signal: AbortSignal.timeout(90000) });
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
  $('live-capture-hint').hidden = !available || state.local;
  changeText($('live-capture-hint'), screenshots.canCapturePreview() ?
    'Use ' + (state?.role === 'guest' ? 'Save with snapshot' : 'Capture preview') + ' and choose This Tab when the browser asks.' :
    'To capture directly, open SiteNote in desktop Chrome or Edge. The owner can also attach an image.');
  if ($('owner-settings-dialog').open) updateSettingsContext();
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
  $('settings-session-mode').textContent = shared ? 'Shared review' : 'Solo review';
  $('settings-share-fields').hidden = !shared || !$('share-link').value;
  $('settings-share-link').value = shared ? $('share-link').value : '';
  $('settings-access').hidden = !shared;
  $('settings-access-status').textContent = shared ? $('client-access-description').textContent : 'Solo reviews do not have a client link.';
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

function render(next) {
  const previous = state;
  state = next;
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
  $('role-label').textContent = state.mode === 'solo' ? 'Flight Deck' : roleName(state.role);
  $('project').hidden = false;
  $('share').hidden = state.role !== 'owner' || state.mode === 'solo';
  $('owner-settings-open').hidden = state.role !== 'owner' || reviewRoute?.[1] !== 'owner';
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
      clientReview = createClientReview({ preview, persist, saved: note => {
        if (note && state && !state.notes.some(item => item.id === note.id)) render({ ...state, notes: [...state.notes, note] });
        void refreshState();
      }, snapshots: localSnapshots, author: identity, onUnavailable: showReviewUnavailable, clearLive: clearLiveDraft,
        capturePreview: !state.local && screenshots.canCapturePreview() ? viewport => screenshots.capturePreview(preview.frame, viewport) : undefined,
        send: body => api(reviewApi + '/notes', body, 'POST', true) });
      preview.enableClient();
    }
    $('send-note-to-ai').hidden = !developer;
    $('auto-packet-control').hidden = !developer || state.mode === 'solo';
    if (developer) {
      $('download-mcp-launcher').href = root + reviewApi + '/mcp-launcher';
      updateMcpConfig();
      try { $('auto-packet').checked = localStorage.getItem(packetPreference()) !== 'false'; } catch {}
      startPendingPacket();
    }
    if (!developer) $('review-context').textContent = 'Check saved feedback and review fixes here.';
    $('bridge-box').hidden = !(state.local && state.role === 'owner');
    if (!$('bridge-box').hidden) {
      // Older rooms could use either bridge mode without recording the selection.
      $('bridge-source').hidden = !!state.source;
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
  if (!preview.focusTarget(markupTarget(item))) return statusMessage('Open the preview to jump to this markup.');
  preferredMarkup = id;
  preview.showNote(id.startsWith('note:') ? id : undefined);
  const notesWereOpen = !$('review-panel').hidden;
  setNotesOpen(false);
  preview.setMode('browse');
  if (notesWereOpen && id.startsWith('note:')) $(clientReview ? 'client-browse' : 'browse').focus({ preventScroll: true });
  renderLiveDrafts();
}

function clearLiveDraft() {
  clearTimeout(draftTimer);
  draftTimer = undefined;
  if (liveReady && socket?.readyState === WebSocket.OPEN) {
    socket.send('{"type":"draft","draft":null}');
    lastLiveDraft = 'null';
  }
}

function queueLiveDraft() {
  if (!draftReady || state?.role !== 'guest' || !liveReady) return;
  clearTimeout(draftTimer);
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
  }, 400);
}

function receiveLiveDraft(message) {
  if (state?.role !== 'owner') return;
  if (message.draft) liveDrafts.set(message.id, message.draft);
  else liveDrafts.delete(message.id);
  renderLiveDrafts();
}

function renderLiveDrafts() {
  const region = $('live-drafts');
  const own = preview.viewport();
  const planes = [], cards = [];
  const drafts = [...liveDrafts].map(([id, item]) => ({ id: 'draft:' + id, item, live: true }));
  const shown = preview.shownNote();
  const localPage = preview.localPage();
  const saved = (preview.hookConnected() ? state?.notes || [] : []).flatMap(item => {
    const fix = [...(item.history || [])].reverse().find(event => event.to === 'fixed' && !event.evidence);
    if (item.status === 'approved' || (item.status === 'fixed' && (fix?.agent || fix?.summary))) return [];
    return [{ id: 'note:' + item.id, item }];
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
    const { strokes: originalStrokes } = item;
    const originalLabels = item.textAnnotations?.length ? item.textAnnotations : item.textPosition ? [{ text: item.text, position: item.textPosition }] : [];
    function fallback(mark) {
      if (!preview.hookConnected()) return;
      const current = preview.currentScroll();
      if (!mark.scroll || mark.scroll.page !== localPage) return;
      const tile = mark.scroll.tile || [0, 0, item.viewport.width, item.viewport.height];
      const source = mark.scroll.viewport || item.viewport;
      const point = ([x, y]) => [((x * item.viewport.width / 100 - tile[0]) * source.width / tile[2] + mark.scroll.x - current.x) / own.width * 100,
        ((y * item.viewport.height / 100 - tile[1]) * source.height / tile[3] + mark.scroll.y - current.y) / own.height * 100];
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
      if (!live) {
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
        if (point) {
          const badge = node('button', 'markup-badge', '#' + (state.notes.findIndex(note => note.id === item.id) + 1));
          badge.type = 'button';
          badge.setAttribute('aria-label', 'Open review note ' + (state.notes.findIndex(note => note.id === item.id) + 1));
          badge.style.left = point[0] + '%'; badge.style.top = point[1] + '%';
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
  changeText($('connection'), text);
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
function showReviewUnavailable(ended = false) {
  if (terminated) return;
  terminated = true;
  clientReview?.stop({ clearOutbox: true });
  setNotesOpen(false);
  document.body.classList.remove('client-review');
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
  for (const id of ['project', 'share', 'client-presence', 'owner-settings-open']) $(id).hidden = true;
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
    if (initializing) {
      restoreDraft();
      clientReview?.start(draftKey);
    }
    const live = socket?.readyState === WebSocket.OPEN;
    connection(live ? 'Live' : navigator.onLine ? 'Connecting' : 'Offline', live);
  } catch (error) {
    if (terminated) return;
    if ([401, 403, 404].includes(error?.status)) {
      showReviewUnavailable(error.status === 401 || error.status === 403);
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
      receiveLiveDraft(message);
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
