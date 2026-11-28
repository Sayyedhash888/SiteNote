const noteDialog = $('action-dialog');
let action, candidate, fileUrl, saving = false, capturing = false;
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
  if (capturing || noteDialog.open) return;
  resetFile();
  if (action?.opener?.isConnected) action.opener.focus({ preventScroll: true });
  else if (action?.note) $('notes').focus({ preventScroll: true });
  $('capture-preview').replaceChildren();
  $('decision-preview').replaceChildren();
  action = null;
  candidate = null;
});

function openAction(type, note, opener) {
  if (action && (capturing || noteDialog.open)) return;
  action = { type, note, opener, pendingKey: note ? type + ':' + note.id : type };
  const isCapture = captureAction(type);
  const fromDraft = pending[action.pendingKey];
  const labels = {
    add: ['Attach a before snapshot', 'Save this note with an image of the page as it looks now.', 'Send note'],
    fixed: ['Mark fixed', 'Capture the updated page so your client can check the change.', 'Send for approval'],
    approved: ['Approve this fix', 'Check the after image before recording your approval.', 'Looks good'],
    open: ['Request more work', 'Tell the developer what still needs to change. Earlier snapshots stay in the item history.', 'Reopen note']
  };
  const [title, copy, button] = labels[type];
  $('action-title').textContent = title;
  $('action-copy').textContent = copy;
  $('confirm-action').textContent = button;
  $('capture-tools').hidden = !isCapture;
  $('feedback-section').hidden = type !== 'open';
  $('decision-preview').hidden = type !== 'approved';
  if (type === 'approved') {
    comparison($('decision-preview'), note);
    for (const image of $('decision-preview').querySelectorAll('img')) image.addEventListener('load', updateConfirm, { once: true });
  }
  $('feedback').value = fromDraft?.feedback || '';
  $('feedback').removeAttribute('aria-invalid');
  showActionError('');
  $('capture-tab').disabled = !isCapture || !screenshots.available() || !preview.isReady();
  $('capture-hint').textContent = $('capture-tab').disabled ?
    'Choose an existing screenshot and crop it here.' : 'In the browser picker, select this ScopeShield tab. Only the preview area is captured.';
  $('confirm-crop').checked = false;
  resetFile();
  candidate = null;
  $('capture-result').hidden = true;
  if (isCapture && fromDraft?.snapshot && (type === 'add' ? fromDraft.text === $('note').value.trim() : fromDraft.version === note.version)) {
    showCandidate({ ...fromDraft.image, url: 'data:image/webp;base64,' + fromDraft.snapshot }, fromDraft.viewport, fromDraft.strokes || []);
    $('confirm-crop').checked = true;
    $('capture-hint').textContent = 'Your confirmed snapshot is ready to retry. Capture again or choose an image to replace it.';
  }
  noteDialog.showModal();
  updateConfirm();
  if (type === 'open') $('feedback').focus();
}

function updateConfirm() {
  const after = $('decision-preview').querySelector('figure:nth-child(2) img');
  $('confirm-action').disabled = saving || !action || action.stale ||
    (action.type === 'approved' && !after?.naturalWidth) ||
    (captureAction(action.type) && (!candidate || !$('confirm-crop').checked));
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

function showCandidate(image, viewport, strokes) {
  candidate = { image, viewport, strokes };
  $('capture-preview').replaceChildren(snapshotFigure('Cropped snapshot', { ...image, viewport }, strokes));
  $('capture-result').hidden = false;
  $('confirm-crop').checked = false;
  showActionError('');
  updateConfirm();
}
function captureContext() {
  const marked = action.type === 'add' && preview.hasMarks();
  if (marked && preview.markIssue()) throw Error(preview.markIssue());
  const viewport = preview.viewport();
  if (!viewport.width || !viewport.height) throw Error('Make the preview visible before attaching an image.');
  return { viewport, strokes: marked ? preview.drawing() : [] };
}
function candidateFrom(image, context) {
  if (context.strokes.length && !screenshots.matches(image.width, image.height, context.viewport)) {
    throw Error('Crop to the same proportions as the marked preview. For an image from another view, clear the drawing and use the note text.');
  }
  showCandidate(image, context.viewport, context.strokes);
}

$('capture-tab').onclick = async () => {
  if (capturing) return;
  const from = action;
  capturing = true;
  document.body.classList.add('capturing');
  let failure;
  try {
    const context = captureContext();
    const generation = preview.generation();
    noteDialog.close();
    preview.frame.scrollIntoView({ block: 'center', inline: 'nearest' });
    const image = await screenshots.capture($('preview-wrap'), () => {
      changeText($('preview-status'), 'Capturing preview…');
    });
    if (preview.generation() !== generation) throw Error('The preview changed while capturing. Try again.');
    const latest = captureContext();
    if (!screenshots.matches(image.width, image.height, latest.viewport) ||
        context.viewport.width !== latest.viewport.width || context.viewport.height !== latest.viewport.height) {
      throw Error('The preview resized during capture. Try again once the preview is visible.');
    }
    resetFile();
    candidateFrom(image, { viewport: latest.viewport, strokes: context.strokes });
  } catch (error) { failure = error.message; }
  finally {
    capturing = false;
    document.body.classList.remove('capturing');
    renderPreviewStatus();
    if (action === from && !noteDialog.open) noteDialog.showModal();
    if (failure) showActionError(failure);
    (failure ? $('capture-tab') : $('confirm-crop')).focus();
    watchActionVersion();
  }
};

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
    if (!context.strokes.length) {
      context.viewport = { width: Math.min(10000, Math.round(crop.width)), height: Math.min(10000, Math.round(crop.height)) };
    }
    candidateFrom(result, context);
    $('confirm-crop').focus();
  } catch (error) {
    if (action === current) showActionError(error.message);
  } finally { button.disabled = false; }
};

$('confirm-action').onclick = async () => {
  if (saving || !action || $('confirm-action').disabled) return;
  const { type, note, pendingKey } = action;
  const details = type === 'add' ? { text: $('note').value.trim() } : { status: type, version: note.version };
  if (type === 'open') {
    details.feedback = $('feedback').value.trim();
    if (!details.feedback) return fieldError('feedback', 'Describe what still needs work.', 'action-error');
  }
  if (captureAction(type)) {
    details.snapshot = candidate.image.url.split(',')[1];
    details.viewport = candidate.viewport;
    if (type === 'add') details.strokes = candidate.strokes;
  }
  const { operationId, image: _image, ...previous } = pending[pendingKey] || {};
  const body = { ...details, operationId: operationId && JSON.stringify(details) === JSON.stringify(previous) ? operationId : newId() };
  pending[pendingKey] = candidate ? { ...body, image: { width: candidate.image.width, height: candidate.image.height } } : body;
  persist();
  const confirm = $('confirm-action');
  const label = confirm.textContent;
  saving = true;
  confirm.textContent = 'Saving…';
  updateConfirm();
  $('close-action').disabled = $('cancel-action').disabled = true;
  showActionError('');
  try {
    await api(reviewApi + '/notes' + (note ? '/' + note.id : ''), body);
    delete pending[pendingKey];
    if (type === 'add') {
      $('note').value = '';
      preview.clear();
      preview.setMode(false);
      filter = 'all';
      $('search').value = '';
    }
    persist();
    noteDialog.close();
    statusMessage(({ add: 'Note saved.', fixed: 'Fix saved and ready for review.', approved: 'Approval saved.', open: 'Note reopened.' })[type]);
    refreshState();
  } catch (error) {
    if (error.status === 409 && error.note) {
      action.stale = true;
      refreshState();
    }
    showActionError(error.message);
  } finally {
    saving = false;
    confirm.textContent = label;
    $('close-action').disabled = $('cancel-action').disabled = false;
    updateConfirm();
  }
};

startReview();
