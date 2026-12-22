function createClientReview({ preview, send, storage, saved, onUnavailable, author, capturePreview, composite,
  getRoute, getCanvas, getText, clearText, label, managed, pinFor, notify, stopCapture,
  pendingChanged = () => {}, draftChanged = () => {}, trackView, canRetryCapture = () => false,
  local = false, canShareTab = () => false, persistent = true }) {
  const $ = id => document.getElementById(id);
  const queue = new Map();
  let namespace, draftRoute, stopped, committing, drainPromise, recovered, statusTimer, status, warning = false;
  let phase = 'BROWSE_IDLE';
  let undoingLegacy, evidencePending, nextOrder = 0, restoring = false;
  let lastDraft, lastMessage, captureFailure, pageGeneration = 0;
  let localFrame;
  function releaseLocalFrame() {
    const frame = localFrame;
    localFrame = undefined;
    if (frame) void frame.result.then(({ image }) => image?.close?.());
  }
  // Start the private still with the first mark, before the reviewer finishes
  // typing or drawing. Nothing goes to the room until Browse or Share.
  function prepareLocal(point) {
    if (!local || stopped || committing || captureFailure || !preview.canSnapshot()) return;
    const view = preview.clientView();
    if ((localFrame && localFrame.key === view.key) || !view.viewport.width || !view.viewport.height) return;
    releaseLocalFrame();
    const result = capturePreview(view.viewport, point).then(image => ({ image }), error => ({ error }));
    localFrame = { key: view.key, result };
  }
  const phaseNames = { browse: 'BROWSE_IDLE', clean: 'MARKUP_CLEAN', dirty: 'MARKUP_DIRTY', committing: 'COMMITTING_TO_BROWSE' };
  const retry = $('client-batch-retry');
  const retryCapture = $('client-batch-retry-capture');
  const shareTab = $('client-batch-share-tab');
  const attach = $('client-batch-attach');
  const discard = $('client-batch-undo');
  const share = $('client-batch-share');
  const recover = $('client-batch-recover');
  const dismiss = $('client-batch-dismiss');
  const options = $('client-batch-options');
  const delay = time => new Promise(resolve => setTimeout(resolve, time));
  const routeKey = route => 'unsaved_draft:' + namespace + ':' + route;
  const tracks = () => preview.draftAnnotations().filter(mark => !mark.stale);
  const items = () => tracks().length + (getCanvas()?.draft().changes.length || 0) + Number(!!getText().trim());
  const dirty = () => !!tracks().length || !!getCanvas()?.isDirty() || !!getText().trim();
  const beforeunload = event => { event.preventDefault(); event.returnValue = ''; };
  function report(stage, error) {
    const message = stage + ': ' + String(error?.message || error).replace(/https?:\/\/\S+|\/(?:preview|owner|r|api\/session)\/\S+/gi, '[URL]').slice(0, 480);
    console.error('SiteNote', message);
    return message;
  }
  function paint() {
    const active = phase === phaseNames.dirty;
    draftChanged(active && !stopped);
    const failed = [...queue.values()].find(entry => entry.failed);
    const captured = preview.capturedView?.();
    $('client-batch').hidden = stopped || !(active || status || queue.size || committing || captured);
    $('client-batch').dataset.phase = phase;
    // The draft bar occupies the idle capture hint's space. Keep the limitation
    // visible at the point of sharing, not only after the note is committed.
    const draftMessage = recovered ? 'Recovered unsaved draft' :
      preview.isDirect?.() && !canRetryCapture() ? 'Draft · No snapshot' : 'Draft · Only you can see this';
    const message = committing ? 'Preparing note…' : active && captureFailure ?
      'Draft not shared. Retry capture or add a screenshot. ' + (captureFailure.reason || '') : failed ? failed.blocked || failed.reason || 'Couldn’t share note. Retry when connected.' :
      active ? draftMessage :
        queue.size ? 'Saving note…' :
          captured ? 'Choose Browse to return to the live page.' : status || '';
    if (message !== lastMessage) {
      $('client-batch-message').textContent = message;
      lastMessage = message;
    }
    retry.hidden = !failed || !!failed.blocked;
    retryCapture.hidden = attach.hidden = !active || !captureFailure;
    shareTab.hidden = retryCapture.hidden || !canShareTab();
    retryCapture.disabled = attach.disabled = !!committing;
    recover.hidden = dismiss.hidden = !failed?.blocked;
    recover.disabled = active || !!committing || restoring;
    dismiss.disabled = restoring;
    share.hidden = discard.hidden = options.hidden = !active;
    if (!active) options.open = false;
    for (const button of document.querySelectorAll('#browse, #client-browse, [data-tool="browse"]')) {
      button.classList.toggle('has-unsaved-draft', active);
      if (active) button.title = 'Browse and share (I)';
      else if (button.dataset.tool) button.title = 'Browse (I)';
      else button.removeAttribute('title');
    }
    const warn = !stopped && (active || committing || queue.size > 0 || evidencePending);
    if (warn !== warning) {
      warning = warn;
      if (warn) window.addEventListener('beforeunload', beforeunload);
      else window.removeEventListener('beforeunload', beforeunload);
    }
  }
  function localSet(key, data, serialized) {
    if (!persistent) return;
    try {
      if (data == null) localStorage.removeItem(key);
      else localStorage.setItem(key, serialized ?? JSON.stringify(data));
    } catch (error) { notify(report('Local draft storage', error)); }
    void storage.then(db => db.notebookMeta(key, data)).catch(error => notify(report('Draft storage', error)));
  }
  async function localGet(key) {
    try {
      const value = localStorage.getItem(key);
      if (value !== null) return JSON.parse(value);
    } catch (error) { notify(report('Local draft recovery', error)); }
    return (await storage).notebookMeta(key);
  }
  function persistDraft() {
    if (!namespace || stopped || committing || restoring) return;
    const hasDraft = dirty();
    if (hasDraft) {
      if (!draftRoute) {
        draftRoute = getRoute();
        localSet('unsaved_route:' + namespace, draftRoute);
      }
      const value = { route: draftRoute, text: getText(), annotations: tracks(),
        canvas: getCanvas()?.draft(), legacyMode: preview.mode(),
        ...(captureFailure && { captureFailure: { sendToAi: captureFailure.sendToAi, keepView: captureFailure.keepView } }) };
      const serialized = JSON.stringify(value);
      if (serialized !== lastDraft) {
        lastDraft = serialized;
        localSet(routeKey(draftRoute), JSON.parse(serialized), serialized);
      }
    } else if (draftRoute) {
      localSet(routeKey(draftRoute), null);
      localSet('unsaved_route:' + namespace, null);
      draftRoute = undefined;
      lastDraft = undefined;
    }
  }
  function update() {
    if (stopped || committing) return;
    phase = dirty() ? phaseNames.dirty : preview.mode() === 'browse' ? phaseNames.browse : phaseNames.clean;
    if (phase !== phaseNames.dirty || (localFrame && localFrame.key !== preview.clientView().key)) releaseLocalFrame();
    if (phase === phaseNames.dirty && !getCanvas()?.usesTools?.()) prepareLocal();
    if (phase !== phaseNames.dirty) captureFailure = undefined;
    persistDraft();
    paint();
  }
  function discardDraft(confirmFirst = true) {
    if (committing || (confirmFirst && items() > 1 && !confirm('Discard this unsaved draft?'))) return false;
    releaseLocalFrame();
    const marks = tracks().map(mark => mark.id);
    getCanvas()?.wipe();
    preview.clearCaptured({ strokes: marks, labels: marks });
    clearText('');
    recovered = false;
    update();
    return true;
  }
  function useBrowse() {
    captureFailure = undefined;
    preview.showCapturedView?.();
    preview.setMode('browse', true);
    getCanvas()?.browse();
    phase = phaseNames.browse;
  }
  async function remember(entry, remove = false) {
    if (!persistent) return;
    try {
      const key = 'sitenote.pending:' + namespace + ':' + entry.id;
      if (remove) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify(entry));
    } catch (error) { notify(report('Session storage', error)); }
    try { await (await storage).storePendingCommit(namespace, entry, remove); }
    catch (error) { notify(report('Draft storage', error)); }
  }
  function savedStatus(withSnapshot = true, reason = '') {
    status = withSnapshot ? label() : 'Note saved without a page snapshot. ' + reason;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { status = undefined; paint(); }, withSnapshot ? 2500 : 15000);
  }
  async function drain() {
    if (stopped || drainPromise || !queue.size) return drainPromise;
    drainPromise = (async () => {
      if (navigator.onLine === false) {
        for (const item of queue.values()) item.failed = true;
        return;
      }
      for (const entry of queue.values()) {
        if (entry.blocked) return;
        entry.failed = false;
        paint();
        for (let attempt = 0; attempt < 3 && !stopped; attempt++) {
          let result;
          try {
            result = await send(entry.body, () => { void remember(entry); });
          } catch (error) {
            entry.failed = true;
            entry.reason = report('Note upload', error);
            if (error.status >= 400 && error.status < 500 && error.status !== 410 && error.status !== 429) {
              entry.blocked = error.status === 409 ? 'A drawing changed before this draft could be shared.' :
                entry.reason;
            }
            await remember(entry);
            if (error.status === 410) { onUnavailable(error.code || 'LINK_EXPIRED'); return; }
            if (entry.blocked || navigator.onLine === false || attempt === 2) return;
            await delay(350 * 2 ** attempt);
            continue;
          }
          // Once acknowledged, only local reconciliation remains. Never requeue it.
          queue.delete(entry.id);
          await remember(entry, true);
          if (stopped) return;
          const confirmed = !!result.note?.before?.id;
          if (entry.body.snapshot && !confirmed) {
            entry.reason = report('Snapshot storage', 'The server did not confirm a saved image.');
            notify(entry.reason);
          }
          savedStatus(confirmed, entry.reason);
          try {
            if (entry.canvas) getCanvas()?.accepted(entry.canvas, false);
            saved(result.note, entry.id);
            pendingChanged();
          } catch (error) {
            report('Review display', error);
            notify('Note saved. Refresh the review to see the latest changes.');
          }
          break;
        }
      }
    })();
    try { await drainPromise; } finally { drainPromise = undefined; paint(); }
  }
  async function transitionToBrowse({ image: chosen, imageViewport, sendToAi = false, afterCapture, keepView = false, retryCapture = false } = {}) {
    if (stopped) return false;
    if (committing) return committing;
    getCanvas()?.finish();
    preview.finishInput();
    if (!dirty()) {
      useBrowse();
      update();
      afterCapture?.();
      return true;
    }
    persistDraft();
    phase = phaseNames.committing;
    const pageAtStart = pageGeneration;
    const marks = tracks();
    const current = preview.clientView();
    const route = getRoute();
    const viewport = current.viewport;
    const data = { viewport, strokes: preview.drawing(undefined, true), textAnnotations: preview.textAnnotations(false, true) };
    const canvas = getCanvas()?.freeze() || { route_path: route, ops: [], shapes: [],
      view: { ...viewport, scrollX: current.scroll?.x || 0, scrollY: current.scroll?.y || 0 } };
    if (canvas.matchesView === false || (draftRoute && draftRoute !== route)) {
      notify('Return to the original preview page to save this draft.');
      update();
      return false;
    }
    const text = (getText().trim() || data.textAnnotations.map(label => label.text).join('\n') ||
      canvas.ops.map(op => op.shape?.props.text).filter(Boolean).join('\n') || 'Review the marked areas.').slice(0, 500);
    const id = crypto.randomUUID();
    const body = { ...data, text, author: author(), operationId: id };
    if (sendToAi || (chosen && captureFailure?.sendToAi)) body.sendToAi = true;
    const hasCanvas = !!getCanvas();
    const hasMarks = !!(data.strokes.length || data.textAnnotations.length || canvas.ops.length);
    if (managed() || hasCanvas) Object.assign(body, { commit_id: id, canvas_ops: canvas.ops, route_path: canvas.route_path });
    const firstShape = canvas.ops.find(op => op.shape)?.shape;
    const target = canvas.marks?.find(mark => mark.type === 'arrow') ||
      canvas.marks?.find(mark => mark.type !== 'text') || canvas.marks?.[0];
    const position = data.textAnnotations[0]?.position || data.strokes[0]?.points[0] || target?.point ||
      (firstShape ? [firstShape.x, firstShape.y].map(n => Math.max(0, Math.min(100, n))) : [50, 50]);
    const witness = local && hasMarks && !chosen ? preview.inspectPoint?.(position) : undefined;
    const prepared = !chosen && !retryCapture && localFrame && localFrame.key === current.key ? localFrame : null;
    if (prepared) localFrame = undefined;
    else releaseLocalFrame();
    const browseLocally = local && !chosen && !afterCapture && !keepView && !retryCapture;
    committing = (async () => {
      let tracked = false;
      async function prepareEvidence() {
        const result = prepared && await prepared.result;
        if (result?.error) throw result.error;
        const source = chosen || result?.image || (viewport.width && viewport.height && await capturePreview(viewport, position, retryCapture));
        try {
          const live = preview.clientView();
          const tabCapture = typeof source?.close === 'function' && preview.isDirect?.() && !current.scroll && !live.scroll;
          const sameView = live.key === current.key || (tabCapture && live.generation === current.generation && getRoute() === route &&
            Math.abs(live.viewport.width - viewport.width) <= viewport.width * .03 &&
            Math.abs(live.viewport.height - viewport.height) <= viewport.height * .1);
          if (!source) throw Error('No preview image was returned.');
          if (!chosen && !sameView) throw Error('The preview changed before capture finished.');
          if (!chosen && !source.cloud && hasMarks) {
            try { tracked = await trackView?.(source, body, canvas.ops, live, position); } catch { /* Evidence can still be saved. */ }
          }
          const cropped = chosen && !hasMarks && imageViewport;
          const image = cropped ? source : await composite(source, canvas, data, managed(), false,
            prepared && target ? position : undefined);
          return { image, snapshot: await (await storage).prepareSnapshot(image, managed(), persistent),
            viewport: cropped ? imageViewport : tabCapture ? live.viewport : viewport, patch: image.visual_patch };
        } finally {
          source?.close?.();
        }
      }
      let evidence;
      try {
        evidence = await prepareEvidence();
        if (!evidence.snapshot?.data) throw Error('The snapshot could not be prepared.');
      } catch (error) {
        if (!stopped) captureFailure = { reason: report('Snapshot', error), sendToAi: !!body.sendToAi, keepView };
        return false;
      }
      // A capture completing during navigation must not publish a draft from the old view.
      if (stopped || pageGeneration !== pageAtStart) return false;
      const stillOnPage = preview.clientView().generation === current.generation && getRoute() === route;
      const needsHeldView = preview.isDirect?.() && !current.scroll && hasMarks && !tracked && stillOnPage;
      const holdView = ((keepView && !current.scroll) || needsHeldView) && !afterCapture;
      body.snapshot = evidence.snapshot;
      body.viewport = evidence.viewport;
      body.canvas_composited = true;
      if (managed() || hasCanvas || preview.isDirect?.()) {
        body.pin = pinFor(body, { ...current, page: route }, position);
        if (canvas.marks?.length) body.pin.marks = canvas.marks;
        const dom = await witness;
        if (stopped || pageGeneration !== pageAtStart) return false;
        if (dom?.dom_context) body.pin.dom = dom;
        if (evidence?.patch) body.pin.visual_patch = evidence.patch;
      }
      const entry = { id, order: ++nextOrder, body, canvas: { ops: canvas.ops, route_path: canvas.route_path } };
      queue.set(id, entry);
      // Keep a recoverable copy synchronously before removing the active draft.
      void remember(entry);
      getCanvas()?.accepted(entry.canvas);
      const ids = marks.map(mark => mark.id);
      preview.clearCaptured({ strokes: ids, labels: ids });
      clearText('');
      recovered = false;
      if (!browseLocally) useBrowse();
      pendingChanged();
      if (holdView) preview.showCapturedView?.(evidence.image, evidence.snapshot.id);
      return true;
    })();
    if (browseLocally) {
      preview.setMode('browse', true);
      getCanvas()?.browse();
    }
    paint();
    let savedDraft;
    try { savedDraft = await committing; }
    finally {
      committing = undefined;
      update();
      if (!stopped) void drain();
    }
    if (savedDraft) afterCapture?.();
    return savedDraft;
  }

  async function start(id) {
    namespace = id;
    if (!persistent) { update(); return; }
    const stored = await (await storage).listPendingCommits(id).catch(error => {
      notify(report('Draft recovery', error));
      return [];
    });
    const prefix = 'sitenote.pending:' + id + ':';
    function restoreEntry(entry, name) {
      if (!entry?.id || typeof entry.id !== 'string' || typeof entry.body?.text !== 'string' ||
          (name && name !== prefix + entry.id)) {
        notify('A damaged pending note could not be restored.');
        return;
      }
      queue.set(entry.id, entry);
    }
    for (const item of stored) restoreEntry(item);
    try {
      for (let i = 0; i < sessionStorage.length; i++) {
        const name = sessionStorage.key(i);
        if (name?.startsWith(prefix)) {
          try { restoreEntry(JSON.parse(sessionStorage.getItem(name)), name); }
          catch { notify('A damaged pending note could not be restored.'); }
        }
      }
    } catch (error) { notify(report('Session recovery', error)); }
    const ordered = [...queue.values()].sort((a, b) => (a.order || 0) - (b.order || 0));
    queue.clear();
    for (const item of ordered) {
      nextOrder = Math.max(nextOrder, item.order || 0);
      // Old clients queued a new note even when image capture failed. Keep those
      // drafts recoverable; reconnecting or reloading is not consent to share them.
      if (!item.body?.snapshot?.data) {
        item.failed = true;
        item.blocked = 'No snapshot was saved. Open this draft to retry or add a screenshot.';
      }
      queue.set(item.id, item);
      if (item.canvas) getCanvas()?.accepted(item.canvas);
    }
    const route = await localGet('unsaved_route:' + id);
    const previous = route && await localGet(routeKey(route));
    if (previous && !stopped) {
      recovered = true;
      draftRoute = route;
      const previousFailure = previous.captureFailure;
      if (route !== getRoute()) preview.navigate(route);
      if (previous.annotations?.length) preview.restoreDraft({ annotations: previous.annotations });
      clearText(previous.text || '');
      if (previous.canvas?.changes?.length || previous.canvas?.inline) getCanvas()?.restore(previous.canvas);
      else preview.setMode(previous.legacyMode === 'marker' ? 'marker' : 'text', true);
      if (previousFailure) captureFailure = { sendToAi: !!previousFailure.sendToAi, keepView: !!previousFailure.keepView };
    } else if (dirty()) {
      recovered = true;
      preview.setMode('text', true);
    }
    update();
    if (queue.size) {
      pendingChanged();
      void drain();
    }
  }

  async function resolveBlocked(reopen) {
    const entry = [...queue.values()].find(item => item.blocked);
    if (!entry || restoring || committing || (reopen && dirty())) return;
    if (!reopen && !confirm('Discard this failed save from this browser?')) return;
    restoring = true;
    paint();
    const editor = getCanvas();
    try {
      if (reopen) {
        const route = getRoute();
        const original = entry.canvas?.route_path || entry.body.route_path;
        if (original && !(editor ? editor.matchesRoute(original) : original === route)) {
          notify('Return to the original preview page to reopen this draft.');
          return;
        }
        if (editor && entry.canvas?.ops.length && await editor.reopen(entry.canvas)) {
          notify('Recovered conflicting drawings as copies.');
        }
        preview.restoreDraft({ strokes: entry.body.strokes || [], textAnnotations: entry.body.textAnnotations || [] });
        clearText(entry.body.text);
        draftRoute = route;
        localSet('unsaved_route:' + namespace, route);
        recovered = true;
        if (!entry.canvas?.ops.length) preview.setMode('text', true);
        if (!entry.body.snapshot?.data) captureFailure = { sendToAi: !!entry.body.sendToAi, keepView: true };
      }
      editor?.dropPending(entry.canvas);
      queue.delete(entry.id);
      pendingChanged();
      await remember(entry, true);
      if (!reopen) void editor?.refresh();
    } catch (error) {
      notify(error.message);
    } finally {
      restoring = false;
      update();
      if (!queue.has(entry.id)) void drain();
    }
  }
  function draftText() {
    const canvas = getCanvas()?.draft();
    return [...new Set([getText().trim(), ...[...queue.values()].map(entry => entry.body.text),
      ...tracks().filter(mark => mark.type === 'text').map(mark => mark.text),
      canvas?.inline?.text, ...(canvas?.changes || []).map(([, shape]) => shape?.props.text)].filter(Boolean))].join('\n\n');
  }
  function legacyUndo() {
    if (undoingLegacy || !['marker', 'text'].includes(preview.mode())) return false;
    const mark = tracks().at(-1);
    if (!mark) return false;
    undoingLegacy = true;
    preview.clearCaptured({ strokes: [mark.id], labels: [mark.id] });
    undoingLegacy = false;
    update();
    return true;
  }
  async function exportEvidence() {
    getCanvas()?.finish();
    preview.finishInput();
    const pending = [...queue.values()].findLast(entry => entry.body.snapshot)?.body.snapshot;
    if (!dirty()) return pending;
    const viewport = preview.viewport();
    if (!viewport.width || !viewport.height) return pending;
    const canvas = getCanvas()?.freeze() || { view: viewport, shapes: [] };
    const legacy = { strokes: preview.drawing(), textAnnotations: preview.textAnnotations() };
    if (getText().trim()) legacy.textAnnotations.push({ text: getText().trim(), position: [5, 8] });
    // The expired invitation may no longer be able to load the underlying site.
    const image = await composite(null, canvas, legacy, managed());
    return { ...(await (await storage).prepareSnapshot(image, managed(), persistent)), markupOnly: true };
  }
  discard.onclick = () => discardDraft();
  share.onclick = () => void transitionToBrowse({ keepView: true });
  retry.onclick = () => void drain();
  const retryWith = method => captureFailure && !committing && transitionToBrowse({
    retryCapture: method, keepView: captureFailure.keepView, sendToAi: captureFailure.sendToAi
  });
  retryCapture.onclick = () => retryWith(true);
  shareTab.onclick = () => canShareTab() && retryWith('tab');
  attach.onclick = () => { if (captureFailure && !committing) $('attach-note-image').click(); };
  recover.onclick = () => void resolveBlocked(true);
  dismiss.onclick = () => void resolveBlocked(false);
  window.addEventListener('online', drain);
  function pagehide() { pageGeneration++; persistDraft(); }
  window.addEventListener('pagehide', pagehide);
  return { start, mark: update, update, prepareLocal, begin: update, dirty, discard: discardDraft, browse: transitionToBrowse, draftText,
    legacyUndo, phase: () => phase, exportEvidence, pendingNotes: () => [...queue.values()].map(entry => entry.body),
    evidencePending(value) { evidencePending = value; paint(); },
    stop() { persistDraft(); stopped = true; releaseLocalFrame(); stopCapture?.(); paint(); window.removeEventListener('online', drain); window.removeEventListener('pagehide', pagehide);
      clearTimeout(statusTimer); } };
}
