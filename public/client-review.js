function clientEvidence(groups) {
  const multiple = groups.length > 1;
  const columns = Math.ceil(Math.sqrt(groups.length));
  const rows = Math.ceil(groups.length / columns);
  const cellWidth = Math.max(...groups.map(group => group.viewport.width));
  const cellHeight = Math.max(...groups.map(group => group.viewport.height));
  const scale = Math.min(1, 1280 / Math.max(columns * cellWidth, rows * cellHeight));
  const viewport = multiple ? {
    width: Math.min(1280, Math.ceil(columns * cellWidth * scale)),
    height: Math.min(1280, Math.ceil(rows * cellHeight * scale))
  } : groups[0].viewport;
  const strokes = [], textAnnotations = [], tiles = [];
  groups.forEach(({ marks, viewport: source, image, scroll }, index) => {
    const width = multiple ? source.width * scale : source.width;
    const height = multiple ? source.height * scale : source.height;
    const left = index % columns * cellWidth * scale;
    const top = Math.floor(index / columns) * cellHeight * scale;
    tiles.push({ image, left, top, width, height });
    const project = ([x, y]) => multiple ? [
      Math.max(0, Math.min(100, (left + x * width / 100) / viewport.width * 100)),
      Math.max(0, Math.min(100, (top + y * height / 100) / viewport.height * 100))
    ].map(roundPosition) : [x, y].map(roundPosition);
    for (const mark of marks) {
      const { witness } = mark;
      const anchor = { ...(scroll ? { scroll: { ...scroll, viewport: source, tile: [left, top, width, height] } } : {}), ...(!witness ? {} : { witness: multiple ? { ...witness, viewport, point: project(witness.point),
        size: witness.size.map(value => value * scale) } : witness }) };
      if (mark.type === 'stroke') strokes.push({ size: mark.width, points: mark.points.map(({ x, y }) => project([x * 100, y * 100])), ...anchor });
      else textAnnotations.push({ text: mark.text, position: project([mark.x * 100, mark.y * 100]), ...anchor });
    }
  });
  return { viewport, strokes, textAnnotations, tiles };
}

async function combineClientImages(tiles, viewport) {
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const context = canvas.getContext('2d');
  context.fillStyle = '#e9e9e9';
  context.fillRect(0, 0, canvas.width, canvas.height);
  const painted = await Promise.all(tiles.map(async ({ image, left, top, width, height }) => {
    if (!image) return false;
    try {
      const source = new Image();
      source.src = image.url;
      await source.decode();
      context.drawImage(source, left, top, width, height);
      return true;
    } catch { return false; }
  }));
  if (!painted.some(Boolean)) return null;
  const { encodeSnapshot, webpDataUrl } = await import('./snapshot-encoding.js');
  const image = await encodeSnapshot(canvas, { x: 0, y: 0, width: canvas.width, height: canvas.height });
  return { url: await webpDataUrl(image.blob), width: image.width, height: image.height };
}

function createClientReview({ preview, send, persist, saved, snapshots, onUnavailable, author, clearLive, capturePreview }) {
  let seconds, savedTimer, savedLabel, storageKey, stopped = false, composite, statusControls;
  let capturing = false, captureFailed = false, captureMessage = '';
  const markViews = new Map(), views = new Map(), outbox = new Map();
  const pill = document.getElementById('client-batch');
  const message = document.getElementById('client-batch-message');
  const undo = document.getElementById('client-batch-undo');
  const retry = document.getElementById('client-batch-retry');
  const capture = document.getElementById('client-capture-preview');
  const saveNote = document.getElementById('client-save-note');
  const batcher = createClientBatcher({ flush, grace: 180, status: value => { seconds = value; showStatus(); } });

  function showStatus() {
    const active = seconds != null;
    const failed = [...outbox.values()].some(entry => entry.failed);
    const controls = `${stopped}:${active}:${failed}:${!!outbox.size}:${!!savedLabel}`;
    if (controls !== statusControls) {
      statusControls = controls;
      pill.hidden = stopped || !(active || outbox.size || savedLabel);
      undo.hidden = !active;
      retry.hidden = !failed || active;
    }
    if (capturePreview) {
      capture.hidden = !active;
      saveNote.hidden = !active || !captureFailed;
      capture.disabled = saveNote.disabled = undo.disabled = capturing;
    }
    const label = active ? (capturePreview ? captureMessage || 'Choose how to save' :
      seconds ? `Saving in ${seconds}s` : 'Saving when you finish') :
      failed ? 'Could not save' : outbox.size ? 'Saving…' : savedLabel ?? '';
    if (message.textContent !== label) message.textContent = label;
  }

  function remember() {
    if (!storageKey) return;
    try {
      if (!outbox.size) sessionStorage.removeItem(storageKey);
      else sessionStorage.setItem(storageKey, JSON.stringify([...outbox.values()].map(({ id, body, groups }) =>
        body ? { id, body } : { id, groups: groups.map(({ viewport, marks, view, image, scroll }) => ({ viewport, marks, scroll, image: view?.image ?? image })) })));
    } catch { /* The current tab still owns the retry queue. */ }
  }

  function mark(id) {
    if (stopped || [...outbox.values()].some(entry => entry.ids?.has(id))) return;
    const { key, viewport, scroll } = preview.clientView();
    if (!viewport.width || !viewport.height) return;
    let view = views.get(key);
    if (!view) {
      view = { key, viewport, scroll };
      views.set(key, view);
    }
    if (!view.ready && !capturePreview) {
      view.ready = preview.takeSnapshot({ preserve: true }).then(image => { view.image = image; });
    }
    markViews.set(id, view);
    pruneViews();
  }

  function pruneViews() {
    const used = new Set(markViews.values());
    for (const [key, view] of views) if (!used.has(view)) views.delete(key);
  }

  function update() {
    if (!storageKey || stopped) return;
    for (const id of markViews.keys()) if (!preview.hasMark(id)) markViews.delete(id);
    pruneViews();
    const marks = preview.draftAnnotations().filter(mark => markViews.has(mark.id));
    const sources = [...new Set(marks.map(mark => markViews.get(mark.id)))];
    if (sources.length < 2) composite = undefined;
    else if (sources.length !== composite?.sources.length || sources.some((view, index) => view !== composite.sources[index])) {
      const next = { sources };
      next.ready = Promise.all(sources.map(view => view.ready)).then(async () => {
        const { tiles, viewport } = clientEvidence(sources.map(view => ({ ...view, marks: [] })));
        next.image = await combineClientImages(tiles, viewport).catch(() => null);
      });
      composite = next;
    }
    const busy = !!capturePreview || preview.inputActive();
    batcher.update(marks.length || (busy && seconds != null) ? marks : null, busy);
  }

  function flush(_, immediate) {
    const groups = new Map();
    for (const mark of preview.draftAnnotations()) {
      const view = markViews.get(mark.id);
      if (!view) continue;
      if (!groups.has(view)) groups.set(view, { view, viewport: view.viewport, scroll: view.scroll, marks: [] });
      groups.get(view).marks.push(mark);
    }
    markViews.clear();
    views.clear();
    if (!groups.size) return;
    const entry = { id: crypto.randomUUID(), groups: [...groups.values()], composite };
    composite = undefined;
    entry.ids = new Set(entry.groups.flatMap(group => group.marks.map(mark => mark.id)));
    outbox.set(entry.id, entry);
    remember();
    persist();
    preview.freeze(entry.ids);
    clearLive();
    void submit(entry, immediate);
  }

  function payload(entry, evidence, image) {
    const { viewport, strokes, textAnnotations } = evidence;
    const text = textAnnotations.map(label => label.text).join('\n').slice(0, 500).trim() || 'Review the marked areas.';
    const body = { operationId: entry.id, author: author(), text, viewport, strokes, textAnnotations };
    if (image) {
      const id = crypto.randomUUID();
      body.snapshot = { id, width: image.width, height: image.height, data: image.url.split(',')[1] };
      void snapshots.then(module => module.cacheSnapshot(id, module.imageBlob(image))).catch(() => {});
    }
    return body;
  }

  async function submit(entry, immediate) {
    if (stopped || entry.sending || (entry.preparing && !immediate)) return;
    // A hidden tab can submit sooner while a foreground attempt is assembling evidence.
    const attempt = entry.preparing = Symbol();
    entry.failed = false;
    showStatus();
    try {
      if (!entry.body) {
        let missingRetried = false;
        if (!immediate) {
          await Promise.all(entry.groups.map(group => group.view?.ready));
          const missing = entry.groups.filter(group => !(group.view?.image ?? group.image));
          if (missing.length && !capturePreview && preview.takeSnapshot) {
            const current = preview.clientView?.();
            for (let attempt = 0; attempt < 2 && missing.some(group => !(group.view?.image ?? group.image)); attempt++) {
              if (attempt) await new Promise(resolve => setTimeout(resolve, 250));
              const shot = await preview.takeSnapshot({ preserve: true });
              if (!shot) continue;
              for (const group of missing) {
                if (group.view && (!group.view.key || !current || group.view.key === current.key)) {
                  group.view.image ??= shot;
                }
              }
            }
            if (missing.every(group => !group.view?.image && !group.image) && entry.groups.length === 1) {
              const fallback = await preview.takeSnapshot({ preserve: true });
              if (fallback && entry.groups[0].view) entry.groups[0].view.image = fallback;
            }
            missingRetried = missing.some(group => !!(group.view?.image ?? group.image));
          }
        }
        const evidence = clientEvidence(entry.groups.map(group => ({ ...group, image: group.view?.image ?? group.image })));
        let image = evidence.tiles[0].image;
        if (evidence.tiles.length > 1) {
          if (!immediate && entry.composite && !missingRetried) await entry.composite.ready;
          image = (!missingRetried ? entry.composite?.image : null) ?? (immediate ? null :
            await combineClientImages(evidence.tiles, evidence.viewport).catch(() => null)) ??
            evidence.tiles.find(tile => tile.image)?.image;
        }
        if (stopped || entry.preparing !== attempt) return;
        entry.body = payload(entry, evidence, image);
        remember();
      }
      entry.sending = true;
      const result = await send(entry.body);
      saved(result.note);
      outbox.delete(entry.id);
      remember();
      const marks = entry.groups?.flatMap(group => group.marks) ?? [];
      preview.clearCaptured({ strokes: marks.filter(mark => mark.type === 'stroke').map(mark => mark.id),
        labels: marks.filter(mark => mark.type === 'text').map(mark => mark.id) });
      savedLabel = result.note.before ? 'Saved with snapshot' : 'Saved without a snapshot';
      clearTimeout(savedTimer);
      savedTimer = setTimeout(() => { savedLabel = undefined; showStatus(); }, 4000);
    } catch (error) {
      if ([401, 403, 404].includes(error?.status)) {
        stopped = true;
        batcher.undo();
        clearTimeout(savedTimer);
        outbox.clear();
        remember();
        onUnavailable(error.status === 401 || error.status === 403);
      } else if (entry.preparing === attempt) entry.failed = true;
    } finally {
      if (entry.preparing === attempt) {
        entry.preparing = undefined;
        entry.sending = false;
        showStatus();
      }
    }
  }

  function sendOutstanding(immediate = false) {
    for (const entry of outbox.values()) void submit(entry, immediate);
  }

  undo.onclick = () => {
    const ids = [...markViews.keys()];
    markViews.clear();
    views.clear();
    composite = undefined;
    captureFailed = false;
    captureMessage = '';
    batcher.undo();
    preview.clearCaptured({ strokes: ids, labels: ids });
    clearLive();
    document.querySelector('#client-controls [aria-pressed="true"]')?.focus({ preventScroll: true });
  };
  undo.onpointerdown = event => event.preventDefault();
  retry.onclick = () => sendOutstanding();
  async function captureAndSave(switchToBrowse = false) {
    const { key, viewport } = preview.clientView();
    const view = views.get(key);
    if (!view) {
      captureMessage = 'The preview changed. Undo and mark this view again to capture it.';
      captureFailed = true;
      return showStatus();
    }
    capturing = true;
    captureMessage = 'Choose This Tab';
    showStatus();
    try {
      const image = await capturePreview(viewport);
      if (stopped || views.get(key) !== view) return;
      if (preview.clientView().key !== key) throw Error('The preview changed. Mark this view again to capture it.');
      const toDataUrl = (await snapshots)?.webpDataUrl ?? (await import('./snapshot-encoding.js')).webpDataUrl;
      const url = await toDataUrl(image.blob);
      if (stopped || views.get(key) !== view) return;
      view.image = { url, width: image.width, height: image.height };
      captureFailed = false;
      captureMessage = '';
      batcher.flushNow(false);
      if (switchToBrowse) preview.setMode('browse');
    } catch (error) {
      captureFailed = true;
      captureMessage = error.message;
    } finally { capturing = false; showStatus(); }
  }
  if (capturePreview) {
    capture.onclick = () => captureAndSave(false);
    saveNote.onclick = () => { captureFailed = false; captureMessage = ''; batcher.flushNow(false); };
  }
  function background() {
    batcher.flushNow();
    sendOutstanding(true);
  }

  return {
    mark, update,
    browse() {
      if (capturePreview && seconds != null) {
        if (!capturing) void captureAndSave(true);
        return false;
      }
      batcher.flushNow(false);
    },
    includesInDraft: mark => ![...outbox.values()].some(entry => entry.ids?.has(mark.id)),
    start(key) {
      storageKey = key + '.client-outbox';
      try {
        for (const entry of JSON.parse(sessionStorage.getItem(storageKey) || '[]')) outbox.set(entry.id, entry);
      } catch {}
      const restored = preview.draftAnnotations();
      if (restored.length) {
        const current = preview.clientView?.();
        const view = { key: current?.key, viewport: restored.find(mark => mark.viewport)?.viewport ?? preview.viewport(), scroll: current?.scroll };
        if (view.key) views.set(view.key, view);
        for (const mark of restored) markViews.set(mark.id, view);
      }
      update();
      sendOutstanding();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          if (!capturePreview) { batcher.flushNow(false); sendOutstanding(false); }
        } else sendOutstanding();
      });
      window.addEventListener('pagehide', background);
      window.addEventListener('online', () => sendOutstanding());
    },
    stop(options) {
      stopped = true;
      batcher.undo();
      clearTimeout(savedTimer);
      if (options?.clearOutbox) {
        outbox.clear();
        remember();
        savedLabel = undefined;
      }
    }
  };
}
