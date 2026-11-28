function createPreview({ changed, notify, health }) {
  const canvas = document.getElementById('canvas');
  const frame = document.getElementById('preview');
  const wrap = document.getElementById('preview-wrap');
  const context = canvas.getContext('2d');
  const controls = name => document.getElementById(name);
  let strokes = [], active, basis, issue = '', marker = false, local = false, url = '', generation = 0;
  let scale = 1;
  let ready = false;
  let upstreamError = false;

  function viewport() {
    const { width, height } = canvas.getBoundingClientRect();
    return { width: Math.round(width), height: Math.round(height) };
  }

  function tell(type, fields) {
    if (local && url) frame.contentWindow.postMessage({ type: 'scopeshield:' + type, ...fields }, '*');
  }

  function canDraw() { return !!url && ready && !upstreamError && !issue && !!context; }

  function sameSize(a, b) { return a && b && a.width === b.width && a.height === b.height; }

  function markIssue() {
    if (issue) return issue;
    if (strokes.some(stroke => !fits(stroke))) return 'Some marks are outside this view. Return to the marked area or clear the drawing.';
    return '';
  }

  function fits(stroke) {
    const x = stroke.x || 0;
    const y = stroke.y || 0;
    return !stroke.missing && stroke.points.every(([px, py]) => px + x >= 0 && px + x <= 100 && py + y >= 0 && py + y <= 100);
  }

  function update() {
    canvas.classList.toggle('drawing', marker && canDraw());
    canvas.classList.toggle('visible', (marker && canDraw()) || strokes.length > 0);
    frame.inert = marker && canDraw();
    controls('marker').setAttribute('aria-pressed', String(marker));
    controls('browse').setAttribute('aria-pressed', String(!marker));
    controls('marker-tools').hidden = !marker;
    controls('marker').disabled = !canDraw() && !strokes.length;
    controls('marker-undo').disabled = !strokes.length;
    controls('marker-clear').disabled = !strokes.length;
    const message = markIssue();
    const label = message || (strokes.length ? `${strokes.length} ${strokes.length === 1 ? 'mark' : 'marks'} in this draft.` :
      marker ? 'Draw on the preview, or add a note in words.' : 'Draw in Marker mode or describe the change in words.');
    if (controls('stroke-status').textContent !== label) controls('stroke-status').textContent = label;
    draw();
  }

  function draw() {
    if (!context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (issue) return;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    for (const stroke of strokes) {
      if (stroke.missing) continue;
      const x = point => (point[0] + (stroke.x || 0)) * canvas.width / 100;
      const y = point => (point[1] + (stroke.y || 0)) * canvas.height / 100;
      context.beginPath();
      const first = stroke.points[0];
      context.moveTo(x(first), y(first));
      for (const point of stroke.points.slice(1)) context.lineTo(x(point), y(point));
      if (stroke.points.length === 1) context.lineTo(x(first) + .01, y(first));
      const line = Math.max(.8, (stroke.size / 100) * Math.min(canvas.width, canvas.height));
      context.strokeStyle = '#fff';
      context.lineWidth = line + 2 * scale;
      context.stroke();
      context.strokeStyle = '#121212';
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
    if (strokes.length && width && height && !sameSize(basis, { width, height }) && !issue) {
      issue = 'The preview size changed. Clear and redraw the marks, or use a saved snapshot.';
      changed();
    }
    update();
  }
  new ResizeObserver(resize).observe(canvas);

  const pct = value => Math.round(Math.max(0, Math.min(100, value)) * 100) / 100;
  function locate(event) {
    const box = canvas.getBoundingClientRect();
    return [pct((event.clientX - box.left) / box.width * 100), pct((event.clientY - box.top) / box.height * 100)];
  }

  canvas.addEventListener('pointerdown', event => {
    if (!marker || !canDraw() || !event.isPrimary || event.button !== 0) return;
    if (strokes.length >= 48 || strokes.reduce((sum, stroke) => sum + stroke.points.length, 0) >= 3000) {
      return notify('The drawing is full. Undo a mark or start another note.');
    }
    const [x, y] = locate(event);
    canvas.setPointerCapture(event.pointerId);
    basis = viewport();
    const stroke = { id: crypto.randomUUID(), size: Number(controls('marker-size').value), points: [[x, y]] };
    active = { pointer: event.pointerId, stroke, count: strokes.reduce((sum, item) => sum + item.points.length, 1) };
    strokes.push(stroke);
    tell('anchor', { id: stroke.id, x: x / 100, y: y / 100 });
    update();
    changed();
  });
  canvas.addEventListener('pointermove', event => {
    if (event.pointerId !== active?.pointer || active.count >= 3000) return;
    const point = locate(event);
    const last = active.stroke.points.at(-1);
    if (Math.hypot(point[0] - last[0], point[1] - last[1]) < .19) return;
    active.stroke.points.push(point);
    active.count++;
    draw();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, event => {
    if (event.pointerId !== active?.pointer) return;
    active = null;
    update();
    changed();
  });
  window.addEventListener('message', event => {
    if (!local || !url || event.source !== frame.contentWindow || event.origin !== 'null' || !event.data) return;
    if (event.data.type === 'scopeshield:upstream-error') {
      upstreamError = true;
      health();
      update();
      return;
    }
    if (event.data.type === 'scopeshield:anchor-ready') {
      const stroke = strokes.find(item => item.id === event.data.id);
      if (stroke) stroke.tracked = true;
    }
    if (event.data.type !== 'scopeshield:anchor-move' || !Array.isArray(event.data.changes)) return;
    for (const entry of event.data.changes.slice(0, 48)) {
      if (!entry || typeof entry !== 'object') continue;
      const stroke = strokes.find(item => item.id === entry.id);
      if (!stroke) continue;
      stroke.missing = entry.missing === true;
      if (Number.isFinite(entry.x) && Number.isFinite(entry.y)) {
        stroke.x = entry.x * 100;
        stroke.y = entry.y * 100;
      }
    }
    update();
  });

  function clear() {
    for (const stroke of strokes) tell('remove-anchor', { id: stroke.id });
    strokes = [];
    basis = null;
    active = null;
    issue = '';
    update();
    changed();
  }

  function setMode(next, user = false) {
    if (!next && marker && user && strokes.some(stroke => !stroke.tracked)) {
      issue = 'Browsing can move an untracked mark. Clear and redraw it, or use a saved snapshot.';
      changed();
    }
    marker = next;
    update();
  }

  function invalidate(message) {
    if (strokes.length) issue = message;
    generation++;
    changed();
    update();
  }

  function load() {
    ready = false;
    upstreamError = false;
    invalidate('The preview changed. Clear and redraw the marks, or use a saved snapshot.');
    health();
    if (url) frame.src = url;
  }

  frame.addEventListener('load', () => {
    if (!url || frame.hidden) return;
    const navigation = ready;
    ready = true;
    if (navigation) invalidate('The page changed. Clear and redraw the marks, or use a saved snapshot.');
    health();
    update();
  });
  controls('marker-undo').onclick = () => {
    const removed = strokes.pop();
    if (removed) tell('remove-anchor', { id: removed.id });
    if (!strokes.length) { issue = ''; basis = null; }
    update();
    changed();
  };
  controls('marker-clear').onclick = clear;
  controls('marker-cancel').onclick = () => { clear(); setMode(false); controls('browse').focus(); };
  controls('marker').onclick = () => setMode(true);
  controls('browse').onclick = () => setMode(false, true);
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
      invalidate('The preview disconnected. Clear and redraw the marks, or use a saved snapshot.');
    }
  }

  function drawing() {
    return strokes.map(stroke => ({
      size: stroke.size,
      points: stroke.points.map(([x, y]) => [pct(x + (stroke.x || 0)), pct(y + (stroke.y || 0))])
    }));
  }

  return { frame, viewport, setSource, clear, setMode, markIssue, drawing, generation: () => generation,
    isReady: () => ready && !!url && !upstreamError, error: () => upstreamError, hasMarks: () => strokes.length > 0,
    draft: () => strokes.map(({ size, points }) => ({ size, points })),
    restore(saved) {
      strokes = saved;
      if (strokes.length) issue = 'These marks are from an earlier view. Clear and redraw them, or use a saved snapshot.';
      update();
    }
  };
}
