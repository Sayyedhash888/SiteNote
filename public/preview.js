function createPreview({ changed, moved, resized, notify, health, editingText, liveChanged }) {
  const canvas = document.getElementById('canvas');
  const frame = document.getElementById('preview');
  const wrap = document.getElementById('preview-wrap');
  const context = canvas.getContext('2d');
  const controls = name => document.getElementById(name);
  const annotations = [];
  const strokes = () => annotations.filter(annotation => annotation.type === 'stroke');
  const normalized = ([x, y]) => ({ x: x / 100, y: y / 100 });
  const coordinates = ({ x, y }) => [x * 100, y * 100];
  let active, mode = 'browse', local = false, url = '', generation = 0;
  let scale = 1;
  let ready = false;
  let upstreamError = false;
  let checkSignature, checkSequence = 0, checkKeys = new Map(), matched = new Map();
  let page = '', focus, watchGeneration = 0;
  let shownNote, cleared, undoTimer;
  let canvasNotes = [], hiddenNotes = new Set(), offscreenNotes = false;
  const pct = value => Math.round(Math.max(0, Math.min(100, value)) * 100) / 100;
  const text = createTextAnnotations({ annotations, locate, viewport, pct, notify, moved, tell, changed: () => { update(); changed(); } });

  function viewport() {
    const { width, height } = canvas.getBoundingClientRect();
    return { width: Math.round(width), height: Math.round(height) };
  }

  function tell(type, fields) {
    if (local && url) frame.contentWindow.postMessage({ type: 'scopeshield:' + type, ...fields }, '*');
  }

  function available() { return !!url && ready && !upstreamError; }

  function takeSnapshot() {
    if (!local || !available()) return Promise.resolve(null);
    const id = crypto.randomUUID();
    const current = generation;
    return new Promise(resolve => {
      const finish = image => {
        clearTimeout(timer);
        window.removeEventListener('message', receive);
        resolve(generation === current ? image : null);
      };
      const timer = setTimeout(() => finish(null), 5000);
      function receive(event) {
        if (event.source !== frame.contentWindow || event.origin !== 'null' ||
            event.data?.type !== 'scopeshield:snapshot-result' || event.data.id !== id) return;
        const image = event.data.image;
        finish(image && typeof image.url === 'string' && image.url.length <= 163863 &&
          /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(image.url) &&
          Number.isInteger(image.width) && Number.isInteger(image.height) &&
          image.width > 0 && image.height > 0 && Math.max(image.width, image.height) <= 1280 ? image : null);
      }
      window.addEventListener('message', receive);
      tell('snapshot', { id });
    });
  }
  function canDraw() { return available() && !!context; }

  function visibleStrokes() {
    return available() ? strokes().filter(stroke => !stroke.stale && !stroke.missing && !stroke.occluded) : [];
  }

  function checkLiveTargets(targets) {
    if (!local || !available()) return new Map();
    targets = targets.filter(target => !target.page || target.page === page).slice(0, 136);
    const signature = JSON.stringify(targets);
    if (signature !== checkSignature) {
      checkSignature = signature;
      const next = new Map(targets.map(target => [target.id, JSON.stringify(target)]));
      for (const id of matched.keys()) {
        if (!next.has(id) || next.get(id) !== checkKeys.get(id)) matched.delete(id);
      }
      checkKeys = next;
      tell('check-live', { sequence: ++checkSequence, targets });
    }
    return matched;
  }

  function finishFocus(found) {
    if (!focus) return;
    clearTimeout(focus.timer);
    focus = undefined;
    if (!found) notify('Could not find that markup on the current site. The sketch or saved snapshot is still available.');
  }

  function focusTarget(witness) {
    if (!local || !available() || !witness?.page) return false;
    const base = new URL(url, location.href);
    const destination = new URL(base.pathname.replace(/\/$/, '') + witness.page, base);
    if (destination.origin !== base.origin || !destination.pathname.startsWith(base.pathname)) return false;
    if (focus) clearTimeout(focus.timer);
    focus = { target: { ...witness, id: crypto.randomUUID() }, timer: setTimeout(() => finishFocus(false), 8000) };
    frame.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (page === witness.page) tell('focus-target', { target: focus.target });
    else if (page && page.split('#')[0] === witness.page.split('#')[0]) {
      tell('focus-route', { target: focus.target });
    } else {
      ready = false;
      invalidate();
      frame.src = destination.href;
    }
    return true;
  }

  function update() {
    const marker = mode === 'marker';
    const textMode = mode === 'text' && available();
    const markerInput = marker && !frame.hidden;
    const drawing = marker && canDraw();
    wrap.classList.toggle('annotating', mode !== 'browse');
    frame.inert = mode !== 'browse';
    canvas.classList.toggle('marker-input', markerInput);
    canvas.classList.toggle('drawing', drawing);
    canvas.classList.toggle('visible', markerInput || strokes().length > 0);
    controls('marker').setAttribute('aria-pressed', String(marker));
    controls('browse').setAttribute('aria-pressed', String(mode === 'browse'));
    controls('text-mode').setAttribute('aria-pressed', String(textMode));
    controls('text-mode').disabled = !available();
    text.update(textMode, available());
    const hasText = text.read().length > 0;
    controls('quick-attach').hidden = !hasText;
    controls('focus-note').hidden = hasText;
    controls('marker-tools').hidden = !marker;
    controls('marker').disabled = !available() && !strokes().length;
    controls('marker-undo').disabled = !strokes().length;
    const notice = controls('marker-notice');
    let blocked = '';
    if (marker && !drawing) {
      blocked = !url || upstreamError ? 'Reconnect the preview before drawing.' :
        !ready ? 'Wait for the preview to load before drawing.' : 'The drawing surface is unavailable.';
    }
    const visible = visibleStrokes().length;
    const draftLabels = text.draft().length;
    const hasMarks = strokes().length || draftLabels || canvasNotes.length;
    if (hasMarks) cleared = undefined;
    const clearButton = controls('clear-canvas');
    clearButton.disabled = !hasMarks && !cleared;
    clearButton.textContent = cleared ? 'Undo clear' : 'Clear canvas';
    clearButton.title = cleared ? 'Restore the marks you just cleared' : 'Clear draft marks and hide shown note markup';
    const otherMarks = strokes().length > visible || draftLabels > text.read().length;
    const message = blocked || (available() ? (otherMarks ? 'Some draft marks are hidden in this view.' :
      offscreenNotes ? 'Some open notes are outside this view. Use Notes to find them.' : '') : '');
    notice.hidden = !message;
    if (notice.textContent !== message) notice.textContent = message;
    controls('discard-hidden-marks').hidden = !otherMarks || !available();
    const label = otherMarks ? 'Other draft marks are hidden in this view. A new snapshot includes the marks visible here.' :
      visible ? `${visible} ${visible === 1 ? 'mark' : 'marks'} in this view.` :
        marker ? 'Draw on the preview, or add a note in words.' : 'Draw in Marker mode or describe the change in words.';
    if (controls('stroke-status').textContent !== label) controls('stroke-status').textContent = label;
    draw();
  }

  function draw() {
    if (!context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.lineCap = 'round';
    context.lineJoin = 'round';
    for (const stroke of visibleStrokes()) {
      const x = point => (point.x + (stroke.x || 0) / 100) * canvas.width;
      const y = point => (point.y + (stroke.y || 0) / 100) * canvas.height;
      context.beginPath();
      const first = stroke.points[0];
      context.moveTo(x(first), y(first));
      for (const point of stroke.points.slice(1)) context.lineTo(x(point), y(point));
      if (stroke.points.length === 1) context.lineTo(x(first) + .01, y(first));
      const line = Math.max(.8, (stroke.width / 100) * Math.min(canvas.width, canvas.height));
      context.strokeStyle = '#fff';
      context.lineWidth = line + 2 * scale;
      context.stroke();
      context.strokeStyle = stroke.color;
      context.lineWidth = line;
      context.stroke();
    }
  }

  function resize() {
    const { width, height } = viewport();
    scale = Math.min(devicePixelRatio || 1, 2);
    const dimensions = [width * scale, height * scale].map(Math.round);
    if (canvas.width !== dimensions[0]) canvas.width = dimensions[0];
    if (canvas.height !== dimensions[1]) canvas.height = dimensions[1];
    update();
    resized();
  }
  new ResizeObserver(resize).observe(canvas);

  function locate(event) {
    const box = canvas.getBoundingClientRect();
    return [pct((event.clientX - box.left) / box.width * 100), pct((event.clientY - box.top) / box.height * 100)];
  }

  function anchorStroke(stroke, x, y, bounds) {
    tell('anchor', { id: stroke.id, x: x / 100, y: y / 100, checkVisibility: true, bounds });
  }

  function anchorLoop(stroke) {
    if (!local || stroke.points.length < 8) return;
    const points = stroke.points.map(coordinates);
    const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
    const left = Math.min(...xs), top = Math.min(...ys);
    const width = Math.max(...xs) - left, height = Math.max(...ys) - top;
    const first = points[0], last = points.at(-1);
    if (width < 2 || height < 2 || Math.hypot(last[0] - first[0], last[1] - first[1]) > Math.hypot(width, height) * .4) return;
    const dx = stroke.x || 0, dy = stroke.y || 0;
    tell('remove-anchor', { id: stroke.id });
    stroke.id = crypto.randomUUID();
    stroke.points = points.map(([x, y]) => normalized([pct(x + dx), pct(y + dy)]));
    Object.assign(stroke, { x: 0, y: 0, tracked: false, missing: false, occluded: false, witness: undefined });
    anchorStroke(stroke, pct(left + width / 2 + dx), pct(top + height / 2 + dy), { width, height });
    return true;
  }

  canvas.addEventListener('pointerdown', event => {
    if (mode !== 'marker') return;
    event.preventDefault();
    if (active || !canDraw() || !event.isPrimary || event.button !== 0) return;
    if (strokes().length >= 48 || strokes().reduce((sum, stroke) => sum + stroke.points.length, 0) >= 3000) {
      return notify('The draft is full. Undo a mark, discard hidden marks in Notes, or send the marks in this view.');
    }
    const [x, y] = locate(event);
    canvas.setPointerCapture(event.pointerId);
    const stroke = { type: 'stroke', id: crypto.randomUUID(), viewport: viewport(),
      width: Number(controls('marker-size').value), color: '#121212', points: [normalized([x, y])] };
    active = { pointer: event.pointerId, stroke, count: strokes().reduce((sum, item) => sum + item.points.length, 1) };
    annotations.push(stroke);
    update();
    changed();
  });
  function appendPoint(event) {
    const point = normalized(locate(event));
    const last = active.stroke.points.at(-1);
    if (active.count >= 3000 || Math.hypot(point.x - last.x, point.y - last.y) < .0019) return;
    active.stroke.points.push(point);
    active.count++;
  }
  canvas.addEventListener('pointermove', event => {
    if (event.pointerId !== active?.pointer || mode !== 'marker' || !canDraw()) return;
    const samples = event.getCoalescedEvents?.();
    for (const point of samples?.length ? samples : [event]) appendPoint(point);
    draw();
    moved();
  });
  function finishStroke() {
    if (!active) return;
    const { stroke, pointer } = active;
    active = null;
    if (canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
    if (!anchorLoop(stroke)) anchorStroke(stroke, ...coordinates(stroke.points[0]));
    update();
    changed();
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, event => {
    if (event.pointerId !== active?.pointer) return;
    if (type === 'pointerup') appendPoint(event);
    finishStroke();
  });
  window.addEventListener('message', event => {
    if (!local || !url || event.source !== frame.contentWindow || event.origin !== 'null' || !event.data) return;
    if (event.data.type === 'scopeshield:preview-page') {
      if (event.data.generation !== watchGeneration || typeof event.data.page !== 'string') return;
      if (page && page !== event.data.page) {
        generation++;
        parkStrokes();
        text.hideAnchors();
        update();
      }
      page = event.data.page;
      if (focus?.target.page === page) tell('focus-target', { target: focus.target });
      liveChanged();
      return;
    }
    if (event.data.type === 'scopeshield:focus-result') {
      if (focus && event.data.id === focus.target.id) finishFocus(event.data.found === true);
      return;
    }
    if (event.data.type === 'scopeshield:live-check') {
      if (event.data.sequence !== checkSequence || !Array.isArray(event.data.matches)) return;
      matched = new Map();
      for (const entry of event.data.matches.slice(0, 136)) {
        const { id, point, size } = entry || {};
        if (!checkKeys.has(id) || !Array.isArray(point) || point.length !== 2 ||
            !point.every(n => Number.isFinite(n) && Math.abs(n) < 100000) ||
            !Array.isArray(size) || size.length !== 2 || !size.every(n => Number.isFinite(n) && n > 0 && n <= 100000)) continue;
        matched.set(id, { point, size });
      }
      liveChanged();
      return;
    }
    if (event.data.type === 'scopeshield:upstream-error') {
      upstreamError = true;
      health();
      update();
      moved();
      liveChanged();
      return;
    }
    if (event.data.type === 'scopeshield:anchor-ready') {
      const stroke = strokes().find(item => item.id === event.data.id);
      if (stroke) {
        stroke.tracked = true;
        stroke.witness = event.data.witness;
        stroke.occluded = event.data.visible === false;
        update();
        changed();
      } else if (typeof event.data.id === 'string' && text.anchorReady(event.data)) {
        update();
        changed();
      }
    }
    if (event.data.type !== 'scopeshield:anchor-move' || !Array.isArray(event.data.changes)) return;
    for (const entry of event.data.changes.slice(0, 68)) {
      if (typeof entry?.id !== 'string') continue;
      const stroke = strokes().find(item => item.id === entry.id);
      if (!stroke) {
        text.anchorMove(entry);
        continue;
      }
      stroke.missing = entry.missing === true;
      stroke.occluded = entry.visible === false;
      if (Number.isFinite(entry.x) && Number.isFinite(entry.y)) {
        stroke.x = entry.x * 100;
        stroke.y = entry.y * 100;
      }
    }
    update();
    moved();
  });

  function clear(ids) {
    for (const stroke of strokes()) {
      if (ids && !ids.includes(stroke.id)) continue;
      tell('remove-anchor', { id: stroke.id });
      if (active?.stroke === stroke) active = null;
      annotations.splice(annotations.indexOf(stroke), 1);
    }
    update();
    changed();
  }

  function setMode(next) {
    finishStroke();
    if (next !== 'text') text.finish();
    if (next === 'marker' && mode !== 'marker') tell('clear-selection');
    mode = next;
    update();
    moved();
  }

  function parkStrokes() {
    active = null;
    for (const stroke of strokes()) {
      if (stroke.witness?.context) stroke.missing = true;
      else stroke.stale = true;
    }
  }

  function invalidate() {
    parkStrokes();
    text.finish();
    text.resetAnchors();
    page = '';
    watchGeneration++;
    checkSignature = undefined;
    matched = new Map();
    checkKeys = new Map();
    checkSequence++;
    generation++;
    changed();
    update();
    liveChanged();
  }

  function load() {
    if (focus) finishFocus(true);
    ready = false;
    upstreamError = false;
    invalidate();
    health();
    if (url) frame.src = url;
  }

  frame.addEventListener('load', () => {
    if (!url || frame.hidden) return;
    const navigation = ready;
    ready = true;
    if (navigation) invalidate();
    tell('watch-page', { generation: watchGeneration });
    restoreAnchors();
    health();
    update();
    moved();
    liveChanged();
  });
  controls('marker-undo').onclick = () => {
    const removed = strokes().at(-1);
    if (removed) clear([removed.id]);
    update();
    changed();
  };
  controls('clear-canvas').onclick = () => {
    clearTimeout(undoTimer);
    if (cleared) {
      const previous = cleared;
      cleared = undefined;
      const sameView = previous.generation === generation;
      annotations.push(...previous.strokes.map(stroke => ({ ...stroke, missing: !!stroke.witness?.context,
        stale: stroke.stale || (!stroke.witness?.context && !sameView) })));
      shownNote = previous.shownNote;
      hiddenNotes = previous.hiddenNotes;
      text.restore(previous.labels, sameView);
      restoreAnchors();
      update();
      changed();
      liveChanged();
      return;
    }
    const previous = { strokes: strokes(), labels: text.draft(), shownNote, generation, hiddenNotes };
    hiddenNotes = new Set([...hiddenNotes, ...canvasNotes]);
    canvasNotes = [];
    shownNote = undefined;
    clear();
    text.clear();
    cleared = previous;
    update();
    liveChanged();
    undoTimer = setTimeout(() => { cleared = undefined; update(); }, 10000);
  };
  controls('discard-hidden-marks').onclick = () => {
    const visible = new Set(visibleStrokes());
    const labels = new Set(text.visibleIds());
    clear(strokes().filter(stroke => !visible.has(stroke)).map(stroke => stroke.id));
    text.clear(text.draft().filter(label => !labels.has(label.id)).map(label => label.id));
    controls('note').focus({ preventScroll: true });
  };
  controls('marker-cancel').onclick = () => { setMode('browse'); controls('browse').focus(); };
  controls('marker').onclick = () => setMode('marker');
  controls('browse').onclick = () => setMode('browse');
  controls('text-mode').onclick = () => {
    editingText();
    setMode('text');
    text.focus();
  };
  controls('refresh').onclick = load;
  controls('viewport-size').onchange = event => {
    wrap.classList.toggle('mobile', event.target.value === 'mobile');
    resize();
  };

  function setSource(next, isLocal) {
    if (url === next && local === isLocal) return;
    url = next;
    local = isLocal;
    frame.hidden = !url;
    if (url) {
      frame.sandbox.value = local ? 'allow-scripts allow-forms' : 'allow-scripts allow-forms allow-same-origin';
      load();
    } else {
      frame.removeAttribute('src');
      ready = false;
      invalidate();
    }
  }

  function drawing(visible = visibleStrokes(), withWitness = false) {
    return visible.map(stroke => ({
      size: stroke.width,
      points: stroke.points.map(({ x, y }) => [pct(x * 100 + (stroke.x || 0)), pct(y * 100 + (stroke.y || 0))]),
      ...(withWitness && stroke.witness ? { witness: { ...stroke.witness,
        point: [pct(stroke.witness.point[0] + (stroke.x || 0)), pct(stroke.witness.point[1] + (stroke.y || 0))] } } : {})
    }));
  }

  function restoreAnchors() {
    for (const stroke of strokes()) {
      if (stroke.witness?.context && !stroke.stale) tell('restore-anchor', { target: { ...stroke.witness, id: stroke.id } });
    }
    text.restoreAnchors();
  }

  function liveStrokes() {
    const visible = new Set(visibleStrokes());
    return strokes().flatMap(stroke => {
      if (stroke !== active?.stroke && stroke.witness?.context && !stroke.stale) {
        return [{ size: stroke.width, points: stroke.points.map(coordinates), witness: stroke.witness }];
      }
      return visible.has(stroke) ? drawing([stroke]) : [];
    });
  }

  return { frame, viewport, setSource, setMode, drawing, takeSnapshot, generation: () => generation,
    isReady: available, error: () => upstreamError,
    shownNote: () => shownNote,
    showNote(id) { shownNote = id; if (id) hiddenNotes.delete(id); changed(); },
    hiddenNotes: () => [...hiddenNotes],
    restoreHiddenNotes(ids) { hiddenNotes = new Set(ids); },
    setCanvasNotes(ids, offscreen) {
      if (offscreen === offscreenNotes && ids.join() === canvasNotes.join()) return;
      canvasNotes = ids;
      offscreenNotes = offscreen;
      update();
    },
    textAnnotations: text.read,
    captureIds: () => ({ strokes: visibleStrokes().map(stroke => stroke.id), labels: text.visibleIds() }),
    clearCaptured({ strokes, labels }) { clear(strokes); text.clear(labels); },
    liveStrokes,
    checkLiveTargets, focusTarget, localPage: () => page,
    hasDraft: () => annotations.some(mark => mark.type === 'stroke' || mark.text.trim()),
    draftAnnotations: () => annotations.flatMap(({ type, id, color, width, points, viewport, text, x, y, witness, stale }) => {
      const common = { type, id, color, witness, stale };
      if (type === 'stroke') return [{ ...common, width, points, viewport }];
      return text.trim() ? [{ ...common, x, y, text: text.trim() }] : [];
    }),
    restoreDraft(saved) {
      const marks = saved.annotations ?? [
        ...(saved.strokes || []).map(({ size, points, ...mark }) =>
          ({ ...mark, type: 'stroke', width: size, points: points.map(normalized) })),
        ...(saved.textAnnotations || []).map(({ position, ...mark }) =>
          ({ ...mark, type: 'text', ...normalized(position) }))
      ];
      annotations.push(...marks.filter(mark => mark.type === 'stroke').map(stroke => ({
        ...stroke, color: '#121212', id: stroke.id ?? crypto.randomUUID(), missing: !!stroke.witness?.context
      })));
      text.restore(marks.filter(mark => mark.type === 'text').map(({ x, y, ...label }) =>
        ({ ...label, position: coordinates({ x, y }) })));
      update();
    }
  };
}
