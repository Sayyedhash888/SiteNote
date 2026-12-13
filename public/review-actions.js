const noteDialog = $('action-dialog');
let action, candidate, fileUrl, saving = false;
const captureAction = type => type === 'add' || type === 'fixed';

function showActionError(message) {
  if (message) console.error('SiteNote review action', message);
  $('action-error').textContent = message;
}
function resetFile() {
  if (fileUrl) URL.revokeObjectURL(fileUrl);
  fileUrl = null;
  $('snapshot-file').value = '';
  $('crop-image').removeAttribute('src');
  $('crop-panel').hidden = true;
}
function syncActionCapture() {
  if (!action || !captureAction(action.type)) return;
  const readiness = canRenderRoom() && !cloudConsent.declined(state.roomId) ? 'cloud' :
    !preview.isReady() ? 'opening' : preview.canSnapshot() ? 'connected' :
    screenshots.canCapturePreview() ? 'tab' : 'unavailable';
  $('capture-preview-button').hidden = readiness === 'opening' || readiness === 'unavailable';
  if (action.captureReadiness === readiness) return;
  action.captureReadiness = readiness;
  // Do not replace crop or confirmed-retry instructions when the preview reconnects.
  if (action.capturing || action.restoring || action.retryDraft || candidate || fileUrl || saving) return;
  changeText($('capture-hint'), readiness === 'opening' ? 'The preview is not ready to capture.' :
    readiness === 'connected' ? 'Capture the visible preview without sharing your screen.' :
    readiness === 'cloud' ? 'Check the Cloud Render image before attaching it.' :
    readiness === 'tab' ? 'For Capture preview, choose This Tab when your browser asks.' :
    action.type === 'fixed' ? 'This browser cannot capture this preview. An after snapshot is required to save the fix.' :
    'This browser cannot capture this preview. Choose an image of the marked view.');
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
  document.body.classList.remove('after-capture-full-preview');
  if (action?.opener?.isConnected) action.opener.focus({ preventScroll: true });
  else if (action?.note) $('notes').focus({ preventScroll: true });
  $('capture-preview').replaceChildren();
  $('decision-preview').replaceChildren();
  action = null;
  candidate = null;
  syncFixReview();
});

async function openAction(type, note, opener, { onDecision } = {}) {
  if (saving || noteDialog.open || action?.restoring) return;
  action = { type, note, opener, onDecision, pendingKey: note ? type + ':' + note.id : type };
  const isCapture = captureAction(type);
  const beforeViewport = note?.before?.viewport || note?.viewport;
  if (type === 'fixed' && note?.before && beforeViewport?.width && !$('review-panel').hidden &&
      state.role === 'owner' && !previewFullscreen() && matchMedia('(min-width: 1060px)').matches) {
    const current = preview.viewport();
    const fullWidth = preview.frame.closest('.preview-stage')?.clientWidth;
    // An open Notes sidebar narrows desktop previews. Restore the original
    // width for this dialog only when the saved frame matches the full pane.
    if (current.width + 2 < beforeViewport.width && Math.abs(fullWidth - beforeViewport.width) <= 2 &&
        Math.abs(current.height - beforeViewport.height) <= 2) {
      document.body.classList.add('after-capture-full-preview');
    }
  }
  const fromDraft = pending[action.pendingKey];
  const labels = {
    add: ['Add a screenshot', 'Capture the preview or crop an existing image of the marked view.', 'Share with screenshot'],
    fixed: [note?.status === 'fixed' ? 'Attach after snapshot' : 'Mark fixed',
      'Capture the updated page so reviewers can see the fix.',
      state.mode === 'solo' ? 'Save fix evidence' : 'Send for approval'],
    approved: ['Approve this fix', onDecision ? 'Confirm your name to record the approval.' :
      'Review the updated site before recording your approval. Compare the before and after images when they are available.', 'Looks good'],
    open: ['Request more work', 'Describe what still needs to change. Earlier snapshots stay in the item history.', 'Reopen note']
  };
  const [title, copy, button] = labels[type];
  $('action-title').textContent = title;
  $('action-copy').textContent = copy;
  $('confirm-action').textContent = button;
  $('capture-tools').hidden = !isCapture;
  $('feedback-section').hidden = type !== 'open';
  const showComparison = type === 'approved' && !onDecision;
  $('decision-preview').hidden = !showComparison;
  $('reviewer-name-field').hidden = type !== 'approved' || state.role !== 'guest';
  $('reviewer-name').removeAttribute('aria-invalid');
  $('reviewer-name').value = fromDraft?.reviewerName || (state.role === 'guest' ? guestName : '');
  if (!$('reviewer-name').value && !$('reviewer-name-field').hidden) {
    try { $('reviewer-name').value = localStorage.getItem('sitenote.reviewer.' + state.draftId) || ''; } catch {}
  }
  if (showComparison) {
    comparison($('decision-preview'), note);
  }
  $('feedback').value = fromDraft?.feedback || '';
  $('feedback').removeAttribute('aria-invalid');
  showActionError('');
  $('capture-preview-button').disabled = false;
  $('confirm-crop').checked = false;
  resetFile();
  candidate = null;
  $('capture-result').hidden = true;
  syncActionCapture();
  const current = action;
  if (type === 'fixed' && fromDraft?.snapshot && fromDraft.version === note.version) {
    current.restoring = true;
    current.retryDraft = fromDraft;
  }
  updateConfirm();
  noteDialog.showModal();
  if (type === 'open') $('feedback').focus();
  if (current.restoring) {
    const blob = await localSnapshots.then(storage => storage.loadSnapshot(fromDraft.snapshot.id)).catch(() => undefined);
    if (action !== current) return;
    current.restoring = false;
    if (blob) {
      showCandidate({ ...fromDraft.snapshot, blob }, fromDraft);
      $('confirm-crop').checked = true;
      $('capture-hint').textContent = 'Your confirmed snapshot is ready to retry. Capture again or choose an image to replace it.';
    }
    if (!blob && fromDraft.snapshotDataRequired && !fromDraft.snapshot.data) {
      current.retryDraft = undefined;
      $('capture-hint').textContent = 'Select the image again to retry the snapshot.';
    }
    updateConfirm();
  }
}

function updateConfirm() {
  const confirm = $('confirm-action');
  $('capture-tools').inert = $('feedback-section').inert = $('reviewer-name-field').inert = saving;
  $('snapshot-file').disabled = !!action?.capturing || !!action?.restoring;
  $('remove-image').hidden = !fileUrl && !candidate;
  confirm.disabled = saving || !!(fileUrl && !candidate) || !action || action.stale || action.restoring || action.capturing ||
    (captureAction(action.type) && (candidate ? !$('confirm-crop').checked :
      (action.type === 'add' || !state.local) && !action.retryDraft));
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
function watchActionVersion() {
  if (!action?.note || !noteDialog.open || saving || pending[action.pendingKey]?.operationId) return;
  const latest = state.notes.find(note => note.id === action.note.id);
  if (latest?.version === action.note.version) return;
  action.stale = true;
  showActionError('This item changed in another review. Close this action to see the latest version.');
  updateConfirm();
}

function showCandidate(image, { viewport, strokes, textAnnotations }) {
  candidate = { image, viewport };
  $('capture-preview').replaceChildren(snapshotFigure('Cropped snapshot', { ...image, viewport },
    { strokes, textAnnotations }));
  $('capture-result').hidden = false;
  $('confirm-crop').checked = false;
  showActionError('');
  updateConfirm();
}
function captureContext(type = action.type, viewport = preview.viewport()) {
  if (!viewport.width || !viewport.height) throw Error('Make the preview visible before attaching an image.');
  if (type !== 'add') return { viewport, strokes: [], textAnnotations: [] };
  return { viewport, strokes: preview.drawing(undefined, true), textAnnotations: preview.textAnnotations(false, true),
    hasDrawing: canvasEditor?.isDirty() };
}
async function automaticEvidence(type) {
  if (canRenderRoom()) {
    const context = captureContext(type);
    return { image: await captureWithTabFallback(context.viewport, state.notebookId ? 'context' : 'legacy'), context };
  }
  // A viewport change or a still-loading iframe can invalidate the first attempt.
  for (let attempt = 0; attempt < 2; attempt++) {
    const context = captureContext(type);
    const view = preview.clientView().key;
    let image;
    try { image = await preview.takeSnapshot(); }
    catch (error) {
      if (!attempt) continue;
      if (!screenshots.canCapturePreview() && !canRenderRoom()) throw error;
    }
    if (view !== preview.clientView().key) continue;
    if (image && screenshots.matches(image.width, image.height, context.viewport)) return { image, context };
    if (!attempt) await new Promise(resolve => setTimeout(resolve, 250));
  }
  const context = captureContext(type);
  const image = await captureWithTabFallback(context.viewport, state.notebookId ? 'context' : 'legacy');
  return { image, context };
}

function candidateFrom(image, context) {
  if ((context.strokes.length || context.textAnnotations.length || context.hasDrawing) && !screenshots.matches(image.width, image.height, context.viewport)) {
    throw Error('Crop the screenshot to match the proportions of the marked preview.');
  }
  showCandidate(image, context);
}

$('capture-preview-button').onclick = async event => {
  const current = action;
  const button = event.currentTarget;
  const generation = preview.generation();
  current.capturing = button.disabled = true;
  updateConfirm();
  showActionError('');
  try {
    const context = captureContext();
    const image = await captureWithTabFallback(context.viewport, state.notebookId ? 'context' : 'legacy');
    if (action !== current) return;
    if (generation !== preview.generation()) throw Error('The preview changed. Capture it again.');
    resetFile();
    candidateFrom(image, context);
    $('confirm-crop').focus();
  } catch (error) {
    if (action === current) showActionError(error.message);
  } finally {
    if (action === current) {
      current.capturing = button.disabled = false;
      updateConfirm();
    }
  }
};

const cropInputs = [...document.querySelectorAll('[data-edge]')];
function clearImageChoice() {
  resetFile();
  candidate = null;
  action.retryDraft = undefined;
  $('capture-result').hidden = true;
  $('capture-preview').replaceChildren();
  $('confirm-crop').checked = false;
  updateConfirm();
}
$('remove-image').onclick = () => {
  clearImageChoice();
  showActionError('');
  $('capture-hint').textContent = action.type === 'add' ? 'Choose or capture another screenshot.' :
    'Choose or capture an after image to record this fix.';
  updateConfirm();
  $('snapshot-file').focus();
};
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
  clearImageChoice();
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 20 * 1024 * 1024) {
    return showActionError('Choose a PNG, JPEG, or WebP image up to 20 MiB.');
  }
  const url = URL.createObjectURL(file);
  fileUrl = url;
  updateConfirm();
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
    $('capture-hint').textContent = 'Adjust the crop, then preview and confirm the image.';
    $('apply-crop').focus();
    showActionError('');
    updateConfirm();
  } catch (error) {
    if (action !== current || fileUrl !== url) return;
    clearImageChoice();
    showActionError(error.name === 'EncodingError' ? 'This image could not be opened. Choose another file.' : error.message);
  }
};

$('apply-crop').onclick = async () => {
  const current = action;
  const selectedFile = fileUrl;
  const edges = cropEdges();
  const button = $('apply-crop');
  button.disabled = true;
  try {
    const context = captureContext();
    const image = $('crop-image');
    const { left, right, top, bottom } = edges;
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    const crop = { x: width * left / 100, y: height * top / 100,
      width: width * (100 - left - right) / 100, height: height * (100 - top - bottom) / 100 };
    const result = await screenshots.encode(image, crop, state.notebookId ? 'context' : 'legacy');
    if (action !== current || fileUrl !== selectedFile || cropInputs.some(input => Number(input.value) !== edges[input.dataset.edge])) return;
    if (!context.strokes.length && !context.textAnnotations.length && !context.hasDrawing) {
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
  if (action.type === 'add') {
    const { image, viewport } = candidate;
    noteDialog.close();
    setNotesOpen(false);
    await clientReview.browse({ image, imageViewport: viewport, keepView: true });
    return;
  }
  const { type, note, pendingKey } = action;
  const details = { status: type, version: note.version };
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
  confirm.textContent = 'Saving…';
  updateConfirm();
  $('close-action').disabled = $('cancel-action').disabled = true;
  showActionError('');
  try {
    const { operationId, markIds: _markIds, snapshotDataRequired: _required, ...previous } = pending[pendingKey] || {};
    if (type === 'fixed') {
      const capture = candidate ?? action.retryDraft ?? await automaticEvidence(type);
      if (terminated) return;
      details.viewport = capture.viewport ?? capture.context.viewport;
      details.snapshot = capture.image ? await (await localSnapshots).prepareSnapshot(capture.image, !!state.notebookId, !state.temporary) : capture.snapshot;
      if (capture.image) {
        capture.image.id = details.snapshot.id;
        // Retain the same image and operation ID if the write needs to be retried.
        if (!candidate) action.retryDraft = { viewport: details.viewport, snapshot: details.snapshot };
      }
    }
    const signature = value => {
      const { data, ...snapshot } = value.snapshot || {};
      return JSON.stringify({ ...value, snapshot: value.snapshot ? snapshot : undefined });
    };
    const body = { ...details, operationId: operationId && signature(details) === signature(previous) ? operationId : newId() };
    pending[pendingKey] = { ...body, snapshotDataRequired: !!body.snapshot?.data };
    persist();
    await api(reviewApi + '/notes/' + note.id, body);
    if (terminated) return;
    delete pending[pendingKey];
    if (details.reviewerName) {
      try { localStorage.setItem('sitenote.reviewer.' + state.draftId, details.reviewerName); } catch {}
    }
    persist();
    action.onDecision?.(details.status);
    noteDialog.close();
    statusMessage(({ fixed: 'Fix saved and ready for review.', approved: 'Approval saved.', open: 'Note reopened.' })[type]);
    refreshState();
    if (state.notebookId) notebooks?.changed(state.notebookId);
  } catch (error) {
    if (terminated) return;
    if (error.status === 410) return showReviewUnavailable(error.code);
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
}
$('confirm-action').onclick = submitAction;

void startReview().then(ready => {
  if (ready === false) return;
  if (window.__sitenoteReady) window.__sitenoteReady();
  else {
    document.getElementById('sn-boot')?.remove();
    const app = document.getElementById('app');
    if (app) app.inert = false;
  }
}, () => window.dispatchEvent(new Event('sitenote:boot-error')));
