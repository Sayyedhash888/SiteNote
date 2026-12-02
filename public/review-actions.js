const noteDialog = $('action-dialog');
let action, candidate, fileUrl, beforeCapture, saving = false;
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

async function openAction(type, note, opener, { automatic = false, text } = {}) {
  if (saving || noteDialog.open || action?.restoring) return;
  if (type === 'add' && !state.local) automatic = false;
  action = { type, note, opener, automatic, text, allowMissingSnapshot: type === 'add' && !state.local,
    pendingKey: note ? type + ':' + note.id : type };
  const isCapture = captureAction(type);
  const fromDraft = pending[action.pendingKey];
  const labels = {
    add: [(state.notebookId || canvasEditor?.isDirty()) ? 'Attach preview evidence' : 'Send a note', state.local ?
      'Sending saves your note and attempts to capture only the visible website preview.' :
      'Send your note as is, or attach a cropped image of the page.', (state.notebookId || canvasEditor?.isDirty()) ? 'Browse & share' : 'Send note'],
    fixed: [note?.status === 'fixed' ? 'Attach after snapshot' : 'Mark fixed',
      'Capture the updated page so reviewers can see the fix.',
      state.mode === 'solo' ? 'Save fix evidence' : 'Send for approval'],
    approved: ['Approve this fix', 'Review the updated site before recording your approval. Compare the before and after images when they are available.', 'Looks good'],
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
  $('reviewer-name').value = fromDraft?.reviewerName || (state.role === 'guest' ? guestName : '');
  if (!$('reviewer-name').value && !$('reviewer-name-field').hidden) {
    try { $('reviewer-name').value = localStorage.getItem('sitenote.reviewer.' + state.draftId) || ''; } catch {}
  }
  if (type === 'approved') {
    comparison($('decision-preview'), note);
  }
  $('feedback').value = fromDraft?.feedback || '';
  $('feedback').removeAttribute('aria-invalid');
  showActionError('');
  const captureButton = $('capture-preview-button');
  captureButton.hidden = !screenshots.canCapturePreview() || !preview.isReady();
  captureButton.disabled = false;
  $('capture-hint').textContent = captureButton.hidden ? 'Choose an existing screenshot and crop it here.' :
    'For Capture preview, choose This Tab when your browser asks.';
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
  const current = action;
  if (isCapture && fromDraft?.snapshot && sameDraft) {
    current.restoring = true;
    current.retryDraft = fromDraft;
  }
  updateConfirm();
  if (!automatic) {
    noteDialog.showModal();
    if (type === 'open') $('feedback').focus();
  }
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
  if (automatic) return submitAction();
}

function updateConfirm() {
  const confirm = $('confirm-action');
  if (!saving && action?.type === 'add') {
    confirm.textContent = (state.notebookId || canvasEditor?.isDirty()) ? 'Browse & share' :
      action.allowMissingSnapshot && !fileUrl && !candidate ? 'Send without snapshot' : 'Send note';
  }
  $('capture-tools').inert = $('feedback-section').inert = $('reviewer-name-field').inert = saving;
  $('snapshot-file').disabled = !!action?.capturing || !!action?.restoring;
  $('remove-image').hidden = !fileUrl && !candidate;
  confirm.disabled = saving || !!(fileUrl && !candidate) || !action || action.stale || action.restoring || action.capturing ||
    (captureAction(action.type) && (candidate ? !$('confirm-crop').checked :
      action.type === 'fixed' && !state.local && !action.retryDraft));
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

function showCandidate(image, { viewport, strokes, textPosition, textAnnotations, markIds }) {
  candidate = { image, viewport, strokes, textPosition, textAnnotations, markIds };
  $('capture-preview').replaceChildren(snapshotFigure('Cropped snapshot', { ...image, viewport },
    { strokes, textPosition, textAnnotations, text: draftNoteText() }));
  $('capture-result').hidden = false;
  $('confirm-crop').checked = false;
  showActionError('');
  updateConfirm();
}
function captureContext(type = action.type, viewport = preview.viewport()) {
  if (!viewport.width || !viewport.height) throw Error('Make the preview visible before attaching an image.');
  if (type !== 'add') return { viewport, strokes: [], textAnnotations: [] };
  return { viewport, strokes: preview.drawing(undefined, true), textAnnotations: preview.textAnnotations(false, true),
    markIds: preview.captureIds() };
}
function primeBeforeSnapshot() {
  beforeCapture = undefined;
  const viewport = preview.viewport();
  if (preview.canSnapshot() && viewport.width && viewport.height) {
    const context = captureContext('add', viewport);
    const point = context.textAnnotations[0]?.position || context.strokes[0]?.points[0] || [50, 50];
    beforeCapture = { generation: preview.generation(), context, image: preview.takeSnapshot({ point }) };
  }
}

async function automaticEvidence(type, context) {
  if (type === 'add' && beforeCapture?.generation === preview.generation() &&
      JSON.stringify([context.strokes, context.textAnnotations]) ===
        JSON.stringify([beforeCapture.context.strokes, beforeCapture.context.textAnnotations])) {
    const captured = beforeCapture;
    beforeCapture = undefined;
    const image = await captured.image;
    if (image && captured.generation === preview.generation() &&
        screenshots.matches(image.width, image.height, captured.context.viewport)) {
      return { image, context: captured.context };
    }
  }
  // A viewport change or a still-loading iframe can invalidate the first attempt.
  for (let attempt = 0; attempt < 2; attempt++) {
    context = captureContext(type);
    const point = context.textAnnotations[0]?.position || context.strokes[0]?.points[0] || [50, 50];
    const image = await preview.takeSnapshot({ point });
    if (image && screenshots.matches(image.width, image.height, context.viewport)) return { image, context };
    if (!attempt) await new Promise(resolve => setTimeout(resolve, 250));
  }
  return { context };
}

function candidateFrom(image, context) {
  if ((context.strokes.length || context.textAnnotations.length) && !screenshots.matches(image.width, image.height, context.viewport)) {
    throw Error('Crop to the proportions of the annotated preview. For a different view, remove the marks or text placement and keep the note in words.');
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
    const image = await screenshots.capturePreview(preview.frame, context.viewport);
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
  $('capture-hint').textContent = action.type === 'add' ? 'Image removed. You can send the note or choose another image.' :
    'Choose or capture an after image to record this fix.';
  if (action.type === 'add') action.allowMissingSnapshot = true;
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
    const result = await screenshots.encode(image, crop);
    if (action !== current || fileUrl !== selectedFile || cropInputs.some(input => Number(input.value) !== edges[input.dataset.edge])) return;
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
  if (action.type === 'add' && (state.notebookId || canvasEditor?.isDirty()) && clientReview) {
    const image = candidate?.image;
    const sendToAi = action.opener === $('send-note-to-ai');
    if (action.text && !draftNoteText()) setDraftText(action.text);
    noteDialog.close();
    setNotesOpen(false);
    await clientReview.browse({ image, sendToAi });
    return;
  }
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
    const { operationId, markIds: _markIds, snapshotDataRequired: _required, ...previous } = pending[pendingKey] || {};
    let context = candidate;
    let image = candidate?.image;
    if (captureAction(type)) {
      context ??= action.retryDraft ?? captureContext();
      if (!image && !action.retryDraft && !action.allowMissingSnapshot && state.local) {
        ({ image, context } = await automaticEvidence(type, context));
      }
      if (terminated) return;
      if (image) {
        if (canvasEditor && !image.composited) {
          const canvas = canvasEditor.freeze();
          if (canvas.matchesView && canvas.shapes.length) {
            const { compositeEvidence } = await import('./canvas-render.mjs');
            const rendered = await compositeEvidence(image, canvas.view, canvas.shapes, canvas.pins,
              { strokes: context.strokes, textAnnotations: context.textAnnotations || [] }).catch(() => null);
            if (rendered) {
              image = { ...rendered, id: image.id, composited: true };
              if (type === 'add') details.canvas_composited = true;
            }
          }
        }
        const snapshot = await (await localSnapshots).prepareSnapshot(image, !!state.notebookId);
        details.snapshot = snapshot;
        if (candidate?.image === image) image.id = snapshot.id;
      } else if (action.retryDraft) details.snapshot = action.retryDraft.snapshot;
      if (type === 'fixed' && !details.snapshot) throw Error('The preview could not be captured. Choose a cropped after image.');
      if (type === 'add' && !details.snapshot && !action.allowMissingSnapshot) {
        action.allowMissingSnapshot = true;
        action.automatic = false;
        if (!noteDialog.open) noteDialog.showModal();
        showActionError('The preview could not be captured. Choose an image or send the note without one.');
        return;
      }
      details.viewport = context.viewport;
      if (type === 'add') {
        details.strokes = context.strokes;
        if (context.textPosition) details.textPosition = context.textPosition;
        if (context.textAnnotations?.length) details.textAnnotations = context.textAnnotations;
      }
    }
    const signature = value => {
      const { data, ...snapshot } = value.snapshot || {};
      return JSON.stringify({ ...value, snapshot: value.snapshot ? snapshot : undefined });
    };
    const body = { ...details, operationId: operationId && signature(details) === signature(previous) ? operationId : newId() };
    pending[pendingKey] = { ...body, markIds: context?.markIds, snapshotDataRequired: !!body.snapshot?.data };
    persist();
    const result = await sendReviewNote(body, note?.id);
    if (terminated) return;
    delete pending[pendingKey];
    if (type === 'add') {
      beforeCapture = undefined;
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
      ({ add: details.snapshot ? 'Note saved.' : 'Note saved without a snapshot.', fixed: 'Fix saved and ready for review.', approved: 'Approval saved.', open: 'Note reopened.' })[type]);
    refreshState();
    if (state.notebookId) notebooks?.changed(state.notebookId);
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
      if (action?.automatic) {
        action = null;
        candidate = null;
      }
    }
    confirm.textContent = label;
    $('close-action').disabled = $('cancel-action').disabled = false;
    updateConfirm();
  }
}
$('confirm-action').onclick = submitAction;

startReview();
