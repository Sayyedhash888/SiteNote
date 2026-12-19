function createPreview({ changed, moved, resized, notify, health, editingText, liveChanged, clientMark, clientBrowse,
  beforeViewChange = action => action(), canEdit = () => true, notebook = () => false,
  startDrawing, drawingTool, drawingDraft, clearDrawing, restoreDrawing, capturedViewKey = () => undefined }) {
  const canvas = document.getElementById('canvas');
  const frame = document.getElementById('preview');
  const wrap = document.getElementById('preview-wrap');
  const captured = document.createElement('img');
  captured.className = 'captured-preview';
  captured.alt = 'Captured preview with your shared annotations. Choose Browse to return to the live page.';
  captured.hidden = true;
  frame.parentElement.after(captured);
  const context = canvas.getContext('2d');
  const controls = name => document.getElementById(name);
  const annotations = [];
  const strokes = () => annotations.filter(annotation => annotation.type === 'stroke');
  const normalized = ([x, y]) => ({ x: x / 100, y: y / 100 });
  const coordinates = ({ x, y }) => [x * 100, y * 100];
  let active, mode = 'browse', relayed = false, url = '', generation = 0;
  let scale = 1;
  let ready = false;
  let stagingOrigin, stagingView, stagingCapture = false;
  let upstreamError = false;
  let checkSignature, checkSequence = 0, checkKeys = new Map(), matched = new Map();
  let page = '', directRoute, focus, watchGeneration = 0;
  let shownNote, cleared, undoTimer;
  let canvasNotes = [], hiddenNotes = new Set(), offscreenNotes = false;
  let client = false, hookConnected = false, scrollRevision = 0, scroll = { x: 0, y: 0 };
  const hookWaiters = new Set();
  const pct = value => Math.round(Math.max(0, Math.min(100, value)) * 100) / 100;
  const text = createTextAnnotations({ annotations, locate, viewport, pct, notify, moved, tell,
    marked: id => { const mark = annotations.find(item => item.id === id); if (mark) { mark.scroll = { ...scroll }; mark.viewport = viewport(); } if (client) clientMark(id); },
    currentScroll: () => stagingView || (hookConnected ? scroll : undefined), changed: () => { update(); changed(); }, typed: () => changed(true) });

  function viewport() {
    const { width, height } = canvas.getBoundingClientRect();
    return { width: Math.round(width), height: Math.round(height) };
  }

  function tell(type, fields) {
    if (relayed && url) frame.contentWindow.postMessage({ type: 'scopeshield:' + type, ...fields }, '*');
  }

  function available() { return !!url && ready && !upstreamError; }
  function canSnapshot() { return available() && (relayed ? hookConnected : stagingCapture); }

  function settleHookWaiters() {
    for (const resolve of hookWaiters) resolve();
    hookWaiters.clear();
  }

  function waitForHook() {
    if (!relayed || !available() || hookConnected) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); hookWaiters.delete(done); resolve(); };
      const timer = setTimeout(done, 2000);
      hookWaiters.add(done);
    });
  }

  function inspectPoint(point) {
    if (!relayed || !canSnapshot()) return;
    const id = crypto.randomUUID();
    const key = clientViewKey();
    return new Promise(resolve => {
      function finish(witness) {
        clearTimeout(timer);
        window.removeEventListener('message', receive);
        resolve(key === clientViewKey() ? witness : undefined);
      }
      function receive(event) {
        if (event.source === frame.contentWindow && event.origin === 'null' &&
            event.data?.type === 'scopeshield:pin-result' && event.data.id === id) finish(event.data.witness);
      }
      const timer = setTimeout(finish, 800);
      window.addEventListener('message', receive);
      tell('pin-target', { id, x: point[0] / 100, y: point[1] / 100, scrollX: scroll.x, scrollY: scroll.y });
    });
  }

  function clientViewKey(view = viewport()) {
    return `${generation}:${scrollRevision}:${view.width}:${view.height}`;
  }

  async function takeSnapshot({ preserve = false, point } = {}) {
    await waitForHook();
    if (!canSnapshot()) return null;
    const id = crypto.randomUUID();
    const current = generation;
    const managed = notebook();
    const origin = relayed ? 'null' : stagingOrigin;
    const resultType = relayed ? 'scopeshield:snapshot-result' : 'sitenote:preview-snapshot-result';
    return new Promise((resolve, reject) => {
      const finish = (image, error) => {
        clearTimeout(timer);
        window.removeEventListener('message', receive);
        if (!preserve && generation !== current) error = 'Preview changed during capture.';
        if (image && !error) return resolve(image);
        const reason = String(error || 'Invalid preview image.').replace(/https?:\/\/\S+|\/preview\/\S+/gi, '[URL]').slice(0, 240);
        console.error('SiteNote DOM capture', reason);
        reject(Error(reason));
      };
      // Cold renders of long pages can take longer than a relay asset fetch.
      const timer = setTimeout(() => finish(null, 'Preview capture timed out after 12 seconds.'), 12000);
      async function receive(event) {
        if (event.source !== frame.contentWindow || event.origin !== origin ||
            event.data?.type !== resultType || event.data.id !== id) return;
        if (typeof event.data.error === 'string') return finish(null, event.data.error);
        let image = event.data.image;
        if (relayed && image?.pixels instanceof ImageData) {
          const { pixels } = image;
          if (Math.max(pixels.width, pixels.height) > 1920) return finish(null, 'Preview pixels exceed 1920px.');
          window.removeEventListener('message', receive);
          try {
            const { encodeSnapshot, webpDataUrl } = await import('./snapshot-encoding.js');
            const surface = document.createElement('canvas');
            surface.width = pixels.width;
            surface.height = pixels.height;
            surface.getContext('2d').putImageData(pixels, 0, 0);
            const result = await encodeSnapshot(surface, { x: 0, y: 0, width: pixels.width, height: pixels.height },
              managed ? 'live' : 'live-legacy');
            image = { url: await webpDataUrl(result.blob), width: result.width, height: result.height };
          } catch (error) { return finish(null, error.message); }
        }
        finish(image && typeof image.url === 'string' && image.url.length <= (managed ? 699080 : 163863) &&
          /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(image.url) &&
          Number.isInteger(image.width) && Number.isInteger(image.height) &&
          image.width > 0 && image.height > 0 && Math.max(image.width, image.height) <= 4096 ? image : null);
      }
      window.addEventListener('message', receive);
      const fields = { id, kind: managed ? 'context' : 'legacy', point };
      if (relayed) tell('snapshot', { ...fields, preserve });
      else frame.contentWindow.postMessage({ type: 'sitenote:preview-snapshot', ...fields }, origin);
    });
  }
  function canDraw() { return available() && !!context; }

  function heldSnapshot() {
    const key = capturedViewKey();
    if (key) try { return sessionStorage.getItem(key); } catch {}
  }

  function showCapturedView(image, snapshotId) {
    const key = capturedViewKey();
    if (key) try {
      if (image && snapshotId) sessionStorage.setItem(key, snapshotId);
      else sessionStorage.removeItem(key);
    } catch {}
    if (captured.src) URL.revokeObjectURL(captured.src);
    captured.hidden = !image;
    captured.classList.toggle('drawing-only', !!image?.drawingOnly);
    if (image) captured.src = URL.createObjectURL(image.blob);
    else captured.removeAttribute('src');
    update();
    moved();
  }

  function visibleStrokes() {
    return available() && (hookConnected || mode !== 'browse') ? strokes().filter(stroke => !stroke.stale && !stroke.missing && !stroke.occluded) : [];
  }

  function checkLiveTargets(targets) {
    if (!relayed || !available()) return new Map();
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
    if (!hookConnected || !available() || !witness?.page?.startsWith('/')) return false;
    const base = new URL(url, location.href);
    const prefix = /^\/preview\/[\w-]+\//.exec(base.pathname)?.[0];
    if (!prefix) return false;
    const destination = new URL(prefix.slice(0, -1) + witness.page, base);
    if (destination.origin !== base.origin || !destination.pathname.startsWith(prefix)) return false;
    if (focus) clearTimeout(focus.timer);
    focus = { target: { ...witness, id: crypto.randomUUID() }, timer: setTimeout(() => finishFocus(false), 8000) };
    frame.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (page === witness.page) tell('focus-target', { target: focus.target });
    else if (page && page.split('#')[0] === witness.page.split('#')[0]) {
      tell('focus-route', { target: focus.target });
    } else {
      ready = false;
      invalidate();
      frame.setAttribute('src', destination.href);
    }
    return true;
  }

  function update() {
    const marker = mode === 'marker';
    const textMode = (mode === 'text' || mode === 'pin') && available();
    const vector = mode === 'vector' && drawingTool?.();
    const markSelected = marker || vector === 'draw';
    const textSelected = (mode === 'text' && textMode) || vector === 'text';
    const markerInput = marker && !frame.hidden;
    const drawing = marker && canDraw();
    const locked = !captured.hidden;
    wrap.classList.toggle('annotating', mode !== 'browse' || locked);
    const inert = mode !== 'browse' || locked;
    if (frame.inert !== inert) frame.inert = inert;
    canvas.classList.toggle('marker-input', markerInput);
    canvas.classList.toggle('drawing', drawing);
    canvas.classList.toggle('visible', markerInput || strokes().length > 0);
    controls('marker').setAttribute('aria-pressed', String(markSelected));
    controls('browse').setAttribute('aria-pressed', String(mode === 'browse' && !locked));
    controls('text-mode').setAttribute('aria-pressed', String(textSelected));
    controls('text-mode').disabled = locked || !available();
    if (client) {
      for (const [id, selected] of [['client-browse', mode === 'browse' && !locked], ['client-mark', markSelected], ['client-text', textSelected]]) {
        controls(id).setAttribute('aria-pressed', String(selected));
      }
      controls('client-mark').disabled = controls('client-text').disabled = locked || !available();
    }
    text.update(textMode, available() && (hookConnected || mode !== 'browse'));
    const hasText = text.read().length > 0;
    controls('quick-attach').hidden = !hasText;
    controls('focus-note').hidden = hasText;
    controls('marker-tools').hidden = !marker;
    controls('marker').disabled = locked || (!available() && !strokes().length);
    controls('marker-undo').disabled = !strokes().length;
    const notice = controls('marker-notice');
    let blocked = '';
    if (marker && !drawing) {
      blocked = !url || upstreamError ? 'Reconnect the preview before drawing.' :
        !ready ? 'Wait for the preview to load before drawing.' : 'The drawing surface is unavailable.';
    }
    const visibleInk = visibleStrokes();
    const visible = visibleInk.length;
    const draftLabels = text.draft().length;
    const hasMarks = strokes().length || draftLabels || canvasNotes.length || drawingDraft?.();
    if (hasMarks) cleared = undefined;
    const clearButton = controls('clear-canvas');
    clearButton.disabled = !hasMarks && !cleared;
    const clearLabel = cleared ? 'Undo clear' : 'Clear canvas';
    const clearTitle = cleared ? 'Restore the marks you just cleared' : 'Clear draft marks and hide shown note markup';
    if (clearButton.title !== clearTitle) {
      clearButton.querySelector('span').textContent = clearLabel;
      clearButton.querySelector('use').setAttribute('href', cleared ? '#i-undo' : '#i-trash');
      clearButton.setAttribute('aria-label', clearLabel);
      clearButton.title = clearTitle;
    }
    const otherMarks = strokes().length > visible || draftLabels > text.read().length;
    const message = blocked || (available() ? (otherMarks ? 'Some draft marks are hidden in this view.' :
      offscreenNotes ? 'Some open notes are outside this view. Use Notes to find them.' : '') : '');
    notice.hidden = !message;
    if (notice.textContent !== message) notice.textContent = message;
    controls('discard-hidden-marks').hidden = !otherMarks || !available();
    const label = otherMarks ? 'Other draft marks are hidden in this view. A new snapshot includes the marks visible here.' :
      visible ? `${visible} ${visible === 1 ? 'mark' : 'marks'} in this view.` :
        marker ? 'Draw on the preview, or add a note in words.' : 'Choose Mark to draw, or describe the change in words.';
    if (controls('stroke-status').textContent !== label) controls('stroke-status').textContent = label;
    draw(visibleInk);
  }

  // Scrolling and resize notifications also update the toolbar with a blank canvas.
  let hasInk = false;
  function draw(visible = visibleStrokes()) {
    if (!context || (!hasInk && !visible.length)) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    hasInk = visible.length > 0;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    const view = visible.length && (hookConnected || stagingView) ? viewport() : undefined;
    for (const stroke of visible) {
      const pixelPoint = point => {
        const [x, y] = strokePoint(stroke, point, view);
        return [x * canvas.width / 100, y * canvas.height / 100];
      };
      context.beginPath();
      const first = stroke.points[0];
      const [x, y] = pixelPoint(first);
      context.moveTo(x, y);
      for (const point of stroke.points.slice(1)) context.lineTo(...pixelPoint(point));
      if (stroke.points.length === 1) context.lineTo(x + .01, y);
      const line = Math.max(.8, (stroke.width / 100) * Math.min(canvas.width, canvas.height));
      context.strokeStyle = '#fff';
      context.lineWidth = line + 2 * scale;
      context.stroke();
      context.strokeStyle = stroke.color;
      context.lineWidth = line;
      context.stroke();
    }
  }

  let lastSize, resizeFrame;
  function resize() {
    const { width, height } = viewport();
    scale = Math.min(devicePixelRatio || 1, 2);
    const size = `${width}:${height}:${scale}`;
    if (size === lastSize) return;
    lastSize = size;
    const dimensions = [width * scale, height * scale].map(Math.round);
    if (canvas.width !== dimensions[0]) canvas.width = dimensions[0];
    if (canvas.height !== dimensions[1]) canvas.height = dimensions[1];
    update();
    resized();
  }
  new ResizeObserver(() => {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => { resizeFrame = undefined; resize(); });
  }).observe(canvas);

  function locate(event, box = canvas.getBoundingClientRect()) {
    return [pct((event.clientX - box.left) / box.width * 100), pct((event.clientY - box.top) / box.height * 100)];
  }

  function anchorStroke(stroke, x, y, bounds) {
    tell('anchor', { id: stroke.id, x: x / 100, y: y / 100, checkVisibility: true, bounds });
  }

  function anchorLoop(stroke) {
    if (!relayed || stroke.points.length < 8) return;
    const points = stroke.points.map(coordinates);
    const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
    const left = Math.min(...xs), top = Math.min(...ys);
    const width = Math.max(...xs) - left, height = Math.max(...ys) - top;
    const first = points[0], last = points.at(-1);
    if (width < 2 || height < 2 || Math.hypot(last[0] - first[0], last[1] - first[1]) > Math.hypot(width, height) * .4) return;
    const dx = stroke.x || 0, dy = stroke.y || 0;
    tell('remove-anchor', { id: stroke.id });
    if (!client) stroke.id = crypto.randomUUID();
    stroke.points = points.map(([x, y]) => normalized([pct(x + dx), pct(y + dy)]));
    Object.assign(stroke, { x: 0, y: 0, tracked: false, missing: false, occluded: false, witness: undefined,
      scroll: { ...scroll }, viewport: viewport() });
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
    stroke.scroll = { ...scroll };
    if (client) clientMark(stroke.id);
    update();
    changed();
  });
  function appendPoint(event, bounds) {
    const point = normalized(locate(event, bounds));
    const last = active.stroke.points.at(-1);
    if (active.count >= 3000 || Math.hypot(point.x - last.x, point.y - last.y) < .0019) return;
    active.stroke.points.push(point);
    active.count++;
  }
  canvas.addEventListener('pointermove', event => {
    if (event.pointerId !== active?.pointer || mode !== 'marker' || !canDraw()) return;
    const samples = event.getCoalescedEvents?.();
    const bounds = canvas.getBoundingClientRect();
    for (const point of samples?.length ? samples : [event]) appendPoint(point, bounds);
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
    if (!url || event.source !== frame.contentWindow || !event.data) return;
    if (!relayed) {
      if (event.origin !== stagingOrigin) return;
      if (event.data.type === 'sitenote:preview-capture-available' && ready && !stagingCapture) {
        probeCapture();
        return;
      }
      if (event.data.type === 'sitenote:preview-capture-ready' && !stagingCapture &&
          (event.data.generation === undefined || event.data.generation === watchGeneration)) {
        stagingCapture = true;
        health();
      }
      if (event.data.type === 'sitenote:preview-view' && event.data.generation === watchGeneration) {
        const { page: route, x, y, nestedScroll } = event.data;
        if (typeof route !== 'string' || route.length > 1024 || !/^\/(?![\/\\])[^\s?\\]*$/.test(route) ||
            ![x, y].every(value => Number.isFinite(value) && Math.abs(value) <= 1e7)) return;
        const previous = stagingView;
        if (previous?.page === route && previous.x === x && previous.y === y && !nestedScroll) return;
        if (previous && previous.page !== route) {
          generation++;
          parkStrokes();
          text.hideAnchors();
        }
        stagingView = nestedScroll ? undefined : { page: route, x, y };
        directRoute = route;
        scroll = { x, y };
        scrollRevision++;
        update();
        moved();
        liveChanged();
      }
      return;
    }
    if (event.origin !== 'null') return;
    if (event.data.type === 'scopeshield:preview-ready') {
      if (upstreamError) {
        upstreamError = false;
        health();
        update();
      }
      watchPage();
      return;
    }
    if (event.data.type === 'sitenote:scroll' && event.data.generation === watchGeneration) {
      const { scrollX, scrollY, viewportWidth, viewportHeight } = event.data;
      if (![scrollX, scrollY, viewportWidth, viewportHeight].every(Number.isFinite) || viewportWidth <= 0 || viewportHeight <= 0) return;
      const changedScroll = scroll.x !== scrollX || scroll.y !== scrollY;
      if (hookConnected && !changedScroll) return;
      hookConnected = true;
      scroll = { x: scrollX, y: scrollY };
      settleHookWaiters();
      if (changedScroll) {
        scrollRevision++;
        matched = new Map();
        checkSignature = undefined;
      }
      update();
      moved();
      liveChanged();
      return;
    }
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
        matched.set(id, { point, size, match_state: entry.match_state || 'exact', confidence: entry.confidence ?? 1 });
      }
      liveChanged();
      return;
    }
    if (event.data.type === 'scopeshield:upstream-error') {
      upstreamError = true;
      if (mode !== 'browse') setMode('browse', true);
      settleHookWaiters();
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
      const projection = [entry.point, entry.scale, entry.size].every(pair =>
        Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite)) &&
        Number.isInteger(entry.viewport?.width) && Number.isInteger(entry.viewport?.height) ? entry : undefined;
      const stroke = strokes().find(item => item.id === entry.id);
      if (!stroke) {
        text.anchorMove(entry, projection);
        continue;
      }
      stroke.missing = entry.missing === true;
      stroke.occluded = entry.visible === false;
      if (Number.isFinite(entry.x) && Number.isFinite(entry.y)) {
        stroke.x = entry.x * 100;
        stroke.y = entry.y * 100;
        stroke.projection = projection;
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

  function setMode(next, internal = false) {
    if (!internal && next !== 'browse' && !canEdit()) return;
    finishStroke();
    if (next !== 'text' && next !== 'pin') text.finish();
    if (next === 'marker' && mode !== 'marker') tell('clear-selection');
    if (!internal && next === 'browse' && clientBrowse?.() === false) return;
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
    hookConnected = false;
    stagingCapture = false;
    stagingView = undefined;
    settleHookWaiters();
    scroll = { x: 0, y: 0 };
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

  function probeCapture() {
    if (stagingOrigin) frame.contentWindow.postMessage({ type: 'sitenote:preview-capture-probe', generation: watchGeneration }, stagingOrigin);
  }

  function watchPage() {
    tell('watch-page', { generation: watchGeneration, watchScroll: true });
  }

  function load() {
    if (!captured.hidden) showCapturedView();
    if (focus) finishFocus(true);
    ready = false;
    directRoute = undefined;
    upstreamError = false;
    invalidate();
    health();
    if (url) {
      // Public sites keep their own origin. Relay content must have an opaque origin.
      frame.setAttribute('sandbox', relayed ? 'allow-scripts allow-forms' : 'allow-scripts allow-forms allow-same-origin');
      frame.setAttribute('src', url);
    }
  }

  frame.addEventListener('load', () => {
    if (!url || frame.hidden) return;
    const navigation = ready;
    ready = true;
    if (navigation) {
      // A cross-origin document's URL is unreadable. Keep its marks scoped to this load.
      if (!relayed) directRoute = '/__sitenote_view/' + crypto.randomUUID();
      invalidate();
    }
    probeCapture();
    watchPage();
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
      if (previous.drawing) restoreDrawing?.(previous.drawing);
      restoreAnchors();
      update();
      changed();
      liveChanged();
      return;
    }
    const previous = { strokes: strokes(), labels: text.draft(), shownNote, generation, hiddenNotes, drawing: clearDrawing?.() };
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
  wrap.addEventListener('pointerdown', () => tell('scroll-now'));
  wrap.addEventListener('wheel', event => { if (client && !relayed && mode !== 'browse') event.preventDefault(); }, { passive: false });
  controls('marker-cancel').onclick = () => { setMode('browse'); controls('browse').focus(); };
  controls('marker').onclick = () => {
    if (!startDrawing?.('draw')) setMode('marker');
  };
  controls('browse').onclick = () => setMode('browse');
  controls('text-mode').onclick = () => {
    editingText();
    if (startDrawing?.('text')) return;
    setMode('text');
    text.focus();
  };
  controls('client-browse').onclick = controls('browse').onclick;
  controls('client-mark').onclick = controls('marker').onclick;
  controls('client-text').onclick = controls('text-mode').onclick;
  controls('refresh').onclick = () => beforeViewChange(load);
  controls('viewport-size').onchange = event => {
    const control = event.target;
    const next = control.value;
    control.value = wrap.classList.contains('mobile') ? 'mobile' : 'fit';
    beforeViewChange(() => {
      control.value = next;
      wrap.classList.toggle('mobile', next === 'mobile');
      resize();
    });
  };

  function setSource(next, isRelayed) {
    if (url === next && relayed === isRelayed) return;
    url = next;
    relayed = isRelayed;
    stagingOrigin = url && !relayed ? new URL(url).origin : undefined;
    frame.hidden = !url;
    if (!url) frame.removeAttribute('src');
    load();
  }

  function strokePoint(stroke, point, view) {
    const original = coordinates(point);
    const { witness, projection } = stroke;
    if (witness && projection) return original.map((value, index) =>
      projection.point[index] + (value - witness.point[index]) * projection.scale[index]);
    if ((hookConnected || stagingView) && stroke.scroll && stroke.viewport) {
      view ??= viewport();
      return original.map((value, index) => {
        const axis = index ? 'y' : 'x', edge = index ? 'height' : 'width';
        return (value * stroke.viewport[edge] / 100 + stroke.scroll[axis] - scroll[axis]) / view[edge] * 100;
      });
    }
    return [original[0] + (stroke.x || 0), original[1] + (stroke.y || 0)];
  }

  function drawing(visible = visibleStrokes(), withWitness = false) {
    const view = visible.length && (hookConnected || stagingView) ? viewport() : undefined;
    return visible.map(stroke => {
      const witness = withWitness && stroke.witness;
      return {
        size: stroke.width,
        points: stroke.points.map(point => strokePoint(stroke, point, view).map(witness ? roundPosition : pct)),
        ...(witness ? { witness: captureWitness(witness, stroke.projection, [stroke.x || 0, stroke.y || 0]) } : {}),
        ...(withWitness && relayed && page ? { scroll: { ...scroll, page } } : {})
      };
    });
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
      if (stroke.frozen) return [];
      if (stroke !== active?.stroke && stroke.witness?.context && !stroke.stale) {
        return [{ size: stroke.width, points: stroke.points.map(coordinates), witness: stroke.witness }];
      }
      return visible.has(stroke) ? drawing([stroke]) : [];
    });
  }

  return { frame, viewport, setSource, setMode, drawing, takeSnapshot, canSnapshot, inspectPoint, update, focusText: text.focus, generation: () => generation,
    showCapturedView, heldSnapshot, capturedView: () => !captured.hidden,
    mode: () => mode,
    finishInput() { finishStroke(); text.finish(); },
    navigate(route) {
      if (!relayed || !url || !/^\/(?![\/\\])/.test(route)) return false;
      const base = new URL(url, location.href);
      const prefix = /^\/preview\/[\w-]+\//.exec(base.pathname)?.[0];
      if (!prefix) return false;
      const destination = new URL(prefix.slice(0, -1) + route, base);
      if (destination.origin !== base.origin || !destination.pathname.startsWith(prefix)) return false;
      if (destination.href === frame.src) return true;
      ready = false;
      invalidate();
      frame.src = destination.href;
      return true;
    },
    enableClient() { client = true; setMode('browse', true); },
    clientView() {
      const view = viewport();
      return { key: clientViewKey(view), generation,
        viewport: view, scroll: relayed ? { ...scroll, page } : stagingView };
    },
    currentScroll: () => ({ ...scroll, page }),
    hookConnected: () => hookConnected,
    inputActive: () => !!active || text.inputActive(),
    hasMark: id => annotations.some(mark => mark.id === id),
    freeze(ids) {
      if (ids.has(active?.stroke.id)) finishStroke();
      for (const stroke of strokes()) if (ids.has(stroke.id)) stroke.frozen = true;
      text.freeze(ids);
      update();
    },
    isReady: available, isDirect: () => !relayed && available(), error: () => upstreamError,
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
    textAnnotations: (live, withWitness) => text.read(live, withWitness).map(label =>
      withWitness && relayed && page ? { ...label, scroll: { ...scroll, page } } : label),
    captureIds: () => ({ strokes: visibleStrokes().map(stroke => stroke.id), labels: text.visibleIds() }),
    clearCaptured({ strokes, labels }) { clear(strokes); text.clear(labels); },
    liveStrokes,
    checkLiveTargets, focusTarget, localPage: () => page, directRoute: () => directRoute,
    hasDraft: () => annotations.some(mark => mark.type === 'stroke' || mark.text.trim()),
    draftAnnotations: () => annotations.flatMap(({ type, id, color, width, points, viewport, text, x, y, witness, stale, scroll }) => {
      const common = { type, id, color, witness, stale, scroll, viewport };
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
