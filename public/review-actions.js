const noteDialog = $('action-dialog');
let action, candidate, fileUrl, saving = false;
const captureAction = type => type === 'add' || type === 'fixed';

function showActionError(message) { $('action-error').textContent = message; }
function resetFile() {
  if (fileUrl) URL.revokeObjectURL(fileUrl);
  fileUrl = null;
  $('snapshot-file').value = '';
  $('crop-image').removeAttribute('src');
  $('crop-panel').hidden = true;
}
function closeDialog() {
  if (!saving) noteDialog.close();
}
$('close-action').onclick = closeDialog;
$('cancel-action').onclick = closeDialog;
noteDialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
noteDialog.addEventListener('close', () => {
  if (noteDialog.open) return;
  resetFile();
  if (action?.opener?.isConnected) action.opener.focus({ preventScroll: true });
  else if (action?.note) $('notes').focus({ preventScroll: true });
  $('capture-preview').replaceChildren();
  $('decision-preview').replaceChildren();
  action = null;
  candidate = null;
});

function openAction(type, note, opener, { automatic = false, text } = {}) {
  if (saving || noteDialog.open) return;
  action = { type, note, opener, automatic, text, pendingKey: note ? type + ':' + note.id : type };
  const isCapture = captureAction(type);
  const fromDraft = pending[action.pendingKey];
  const labels = {
    add: ['Send a note', state.local ?
      'Sending saves your note and attempts to capture only the visible website preview.' :
      'Send your note as is, or attach a cropped image of the page.', 'Send note'],
    fixed: [note?.status === 'fixed' ? 'Attach after snapshot' : 'Mark fixed',
      state.mode === 'solo' ? 'Capture the updated page so you can compare and verify the fix.' : 'Capture the updated page so your client can check the change.',
      state.mode === 'solo' ? 'Save fix evidence' : 'Send for approval'],
    approved: ['Approve this fix', 'Check the after image before recording your approval.', 'Looks good'],
    open: ['Request more work', 'Describe what still needs to change. Earlier snapshots stay in the item history.', 'Reopen note']
  };
  const [title, copy, button] = labels[type];
  $('action-title').textContent = title;
  $('action-copy').textContent = copy;
  $('confirm-action').textContent = button;
  $('capture-tools').hidden = !isCapture;
  $('feedback-section').hidden = type !== 'open';
  $('decision-preview').hidden = type !== 'approved';
  $('reviewer-name-field').hidden = type !== 'approved' || state.role !== 'guest';
  $('reviewer-name').removeAttribute('aria-invalid');
  $('reviewer-name').value = fromDraft?.reviewerName || '';
  if (!$('reviewer-name').value && !$('reviewer-name-field').hidden) {
    try { $('reviewer-name').value = localStorage.getItem('sitenote.reviewer.' + state.draftId) || ''; } catch {}
  }
  if (type === 'approved') {
    comparison($('decision-preview'), note);
    for (const image of $('decision-preview').querySelectorAll('img')) image.addEventListener('load', updateConfirm, { once: true });
  }
  $('feedback').value = fromDraft?.feedback || '';
  $('feedback').removeAttribute('aria-invalid');
  showActionError('');
  $('capture-hint').textContent = state.local ?
    'You can also choose and crop an existing screenshot.' : 'Choose an existing screenshot and crop it here.';
  $('confirm-crop').checked = false;
  resetFile();
  candidate = null;
  $('capture-result').hidden = true;
  const liveLabels = type === 'add' ? preview.textAnnotations(false, true) : [];
  const ids = preview.captureIds();
  const sameDraft = type === 'add'
    ? fromDraft?.text === (text ?? draftNoteText()) && (fromDraft.markIds
      ? (!(ids.strokes.length || ids.labels.length) || JSON.stringify(ids) === JSON.stringify(fromDraft.markIds))
      : (!ids.strokes.length && (!liveLabels.length || JSON.stringify(liveLabels) === JSON.stringify(fromDraft.textAnnotations))))
    : fromDraft?.version === note.version;
  if (isCapture && fromDraft?.snapshot && sameDraft) {
    showCandidate({ ...fromDraft.image, url: 'data:image/webp;base64,' + fromDraft.snapshot }, fromDraft);
    $('confirm-crop').checked = true;
    $('capture-hint').textContent = 'Your confirmed snapshot is ready to retry. Capture again or choose an image to replace it.';
  }
  updateConfirm();
  if (automatic) return submitAction();
  noteDialog.showModal();
  if (type === 'open') $('feedback').focus();
}

function updateConfirm() {
  const after = $('decision-preview').querySelector('figure:nth-child(2) img');
  $('confirm-action').disabled = saving || !action || action.stale ||
    (action.type === 'approved' && !after?.naturalWidth) ||
    (captureAction(action.type) && (candidate ? !$('confirm-crop').checked : action.type === 'fixed' && !state.local));
}
$('confirm-crop').onchange = updateConfirm;
$('feedback').oninput = () => {
  showActionError('');
  if (action?.type !== 'open' || pending[action.pendingKey]?.operationId) return;
  const feedback = $('feedback').value;
  if (feedback) pending[action.pendingKey] = { feedback };
  else delete pending[action.pendingKey];
  persist();
};
$('decision-preview').addEventListener('snapshot-error', () => {
  if (action?.type !== 'approved') return;
  action.stale = true;
  showActionError('A saved image could not be loaded. Reopen this action to review the fix.');
  updateConfirm();
});
function watchActionVersion() {
  if (!action?.note || !noteDialog.open || saving || pending[action.pendingKey]?.operationId) return;
  const latest = state.notes.find(note => note.id === action.note.id);
  if (latest?.version === action.note.version) return;
  action.stale = true;
  showActionError('This item changed in another review. Close this action to see the latest version.');
  updateConfirm();
}

function showCandidate(image, { viewport, strokes, textPosition, textAnnotations, markIds }) {
  candidate = { image, viewport, strokes, textPosition, textAnnotations, markIds };
  $('capture-preview').replaceChildren(snapshotFigure('Cropped snapshot', { ...image, viewport },
    { strokes, textPosition, textAnnotations, text: draftNoteText() }));
  $('capture-result').hidden = false;
  $('confirm-crop').checked = false;
  showActionError('');
  updateConfirm();
}
function captureContext() {
  const viewport = preview.viewport();
  if (!viewport.width || !viewport.height) throw Error('Make the preview visible before attaching an image.');
  if (action.type !== 'add') return { viewport, strokes: [], textAnnotations: [] };
  return { viewport, strokes: preview.drawing(undefined, true), textAnnotations: preview.textAnnotations(false, true),
    markIds: preview.captureIds() };
}
function candidateFrom(image, context) {
  if ((context.strokes.length || context.textAnnotations.length) && !screenshots.matches(image.width, image.height, context.viewport)) {
    throw Error('Crop to the proportions of the annotated preview. For a different view, remove the marks or text placement and keep the note in words.');
  }
  showCandidate(image, context);
}

const cropInputs = [...document.querySelectorAll('[data-edge]')];
function cropEdges() { return Object.fromEntries(cropInputs.map(input => [input.dataset.edge, Number(input.value)])); }
function updateCrop() {
  const edges = cropEdges();
  const opposite = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
  for (const input of cropInputs) {
    const edge = input.dataset.edge;
    input.max = Math.min(90, 98 - edges[opposite[edge]]);
    input.setAttribute('aria-valuetext', edges[edge] + ' percent');
    $('crop-outline').style[edge] = edges[edge] + '%';
  }
}
for (const input of cropInputs) input.oninput = () => {
  updateCrop();
  candidate = null;
  $('capture-result').hidden = true;
  updateConfirm();
};

$('snapshot-file').onchange = async event => {
  const [file] = event.target.files;
  if (!file) return;
  const current = action;
  resetFile();
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 20 * 1024 * 1024) {
    return showActionError('Choose a PNG, JPEG, or WebP image up to 20 MiB.');
  }
  const url = URL.createObjectURL(file);
  fileUrl = url;
  const image = $('crop-image');
  image.src = url;
  try {
    await image.decode();
    if (action !== current || fileUrl !== url) return;
    if (!image.naturalWidth || image.naturalWidth * image.naturalHeight > 40000000) {
      throw Error('The image is too large. Choose an image under 40 megapixels.');
    }
    candidate = null;
    $('capture-result').hidden = true;
    for (const input of cropInputs) { input.max = 90; input.value = 0; }
    updateCrop();
    $('crop-panel').hidden = false;
    $('apply-crop').focus();
    showActionError('');
    updateConfirm();
  } catch (error) {
    if (action !== current || fileUrl !== url) return;
    resetFile();
    showActionError(error.name === 'EncodingError' ? 'This image could not be opened. Choose another file.' : error.message);
  }
};

$('apply-crop').onclick = async () => {
  const current = action;
  const selectedFile = fileUrl;
  const button = $('apply-crop');
  button.disabled = true;
  try {
    const context = captureContext();
    const image = $('crop-image');
    const { left, right, top, bottom } = cropEdges();
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    const crop = { x: width * left / 100, y: height * top / 100,
      width: width * (100 - left - right) / 100, height: height * (100 - top - bottom) / 100 };
    const result = await screenshots.encode(image, crop);
    if (action !== current || fileUrl !== selectedFile) return;
    if (!context.strokes.length && !context.textAnnotations.length) {
      context.viewport = { width: Math.min(10000, Math.round(crop.width)), height: Math.min(10000, Math.round(crop.height)) };
    }
    candidateFrom(result, context);
    $('confirm-crop').focus();
  } catch (error) {
    if (action === current) showActionError(error.message);
  } finally { button.disabled = false; }
};

async function submitAction() {
  if (saving || !action || $('confirm-action').disabled) return;
  const { type, note, pendingKey, automatic, opener, text } = action;
  const sendToAi = type === 'add' && opener === $('send-note-to-ai');
  const details = type === 'add' ? { text: text ?? draftNoteText() } : { status: type, version: note.version };
  if (sendToAi) details.sendToAi = true;
  if (type === 'open') {
    details.feedback = $('feedback').value.trim();
    if (!details.feedback) return fieldError('feedback', 'Describe what still needs work.', 'action-error');
  }
  if (type === 'approved' && state.role === 'guest') {
    details.reviewerName = $('reviewer-name').value.trim();
    if (!details.reviewerName) return fieldError('reviewer-name', 'Enter your name to approve the fix.', 'action-error');
  }
  const confirm = $('confirm-action');
  const label = confirm.textContent;
  saving = true;
  if (automatic) {
    opener.disabled = true;
    statusMessage('Saving note…');
  }
  confirm.textContent = 'Saving…';
  updateConfirm();
  $('close-action').disabled = $('cancel-action').disabled = true;
  showActionError('');
  try {
    const { operationId, image: _image, markIds: _markIds, ...previous } = pending[pendingKey] || {};
    let context = candidate;
    let image = candidate?.image;
    if (captureAction(type)) {
      context ??= captureContext();
      if (!image && state.local && (type === 'fixed' || !operationId || previous.snapshot)) {
        const captured = await preview.takeSnapshot();
        if (captured && screenshots.matches(captured.width, captured.height, context.viewport)) image = captured;
      }
      if (terminated) return;
      if (type === 'fixed' && !image) throw Error('The preview could not be captured. Choose a cropped after image.');
      if (image) details.snapshot = image.url.split(',')[1];
      details.viewport = context.viewport;
      if (type === 'add') {
        details.strokes = context.strokes;
        if (context.textPosition) details.textPosition = context.textPosition;
        if (context.textAnnotations?.length) details.textAnnotations = context.textAnnotations;
      }
    }
    const body = { ...details, operationId: operationId && JSON.stringify(details) === JSON.stringify(previous) ? operationId : newId() };
    pending[pendingKey] = { ...body, markIds: context?.markIds, image: image && { width: image.width, height: image.height } };
    persist();
    const result = await api(reviewApi + '/notes' + (note ? '/' + note.id : ''), body);
    if (terminated) return;
    delete pending[pendingKey];
    if (type === 'add') {
      setDraftText('');
      if (context.markIds) preview.clearCaptured(context.markIds);
      preview.setMode('browse');
      filter = 'all';
      $('search').value = '';
    }
    if (details.reviewerName) {
      try { localStorage.setItem('sitenote.reviewer.' + state.draftId, details.reviewerName); } catch {}
    }
    persist();
    noteDialog.close();
    if (type === 'add' && action.opener === $('quick-attach')) $('focus-note').focus({ preventScroll: true });
    statusMessage(sendToAi ? aiDeliveryMessage(result) :
      ({ add: image ? 'Note saved.' : 'Note saved without a snapshot.', fixed: 'Fix saved and ready for review.', approved: 'Approval saved.', open: 'Note reopened.' })[type]);
    refreshState();
  } catch (error) {
    if (terminated) return;
    if (error.status === 409 && error.note) {
      action.stale = true;
      refreshState();
    }
    if (automatic) statusMessage(error.message);
    else showActionError(error.message);
  } finally {
    saving = false;
    if (automatic) {
      opener.disabled = false;
      action = null;
      candidate = null;
    }
    confirm.textContent = label;
    $('close-action').disabled = $('cancel-action').disabled = false;
    updateConfirm();
  }
}
$('confirm-action').onclick = submitAction;

startReview();
