function positionNoteLabel(element, [x, y], editing = false) {
  element.style.left = x + '%';
  element.style.top = y + '%';
  // A translated label becomes the containing block of its fixed keyboard
  // editor. Pixel offsets preserve the label anchor without trapping the editor.
  element.style.translate = editing ? '' : `${-x}% ${-y}%`;
  element.style.marginLeft = editing ? (-x * element.offsetWidth / 100) + 'px' : '';
  element.style.marginTop = editing ? (-y * element.offsetHeight / 100) + 'px' : '';
}

const roundPosition = value => Math.round(value * 100) / 100;

function captureWitness(witness, projection, shift) {
  if (!projection) return { ...witness, point: witness.point.map((value, index) => roundPosition(value + shift[index])) };
  const { point, size, viewport } = projection;
  return { ...witness, point: point.map(roundPosition), size, viewport };
}

function createTextAnnotations({ annotations, locate, viewport, pct, changed, typed, moved, notify, tell, marked, currentScroll }) {
  const layer = document.getElementById('text-layer');
  const template = document.getElementById('text-shape-template');
  const place = document.getElementById('place-text');
  const hint = document.getElementById('text-placement-hint');
  const removeButton = document.getElementById('delete-text');
  const labels = () => annotations.filter(annotation => annotation.type === 'text');
  let selected, editing;
  let interactive = false;

  function travel(label) {
    const { width, height } = viewport();
    return { width, height, x: Math.max(width - label.shape.offsetWidth, 1),
      y: Math.max(height - label.shape.offsetHeight, 1) };
  }

  function position(label) {
    const x = label.x * 100, y = label.y * 100;
    const shift = label.shift;
    const scroll = currentScroll();
    if (!shift && scroll && label.scroll && label.viewport) {
      const area = travel(label);
      const oldX = Math.max(label.viewport.width - label.shape.offsetWidth, 1);
      const oldY = Math.max(label.viewport.height - label.shape.offsetHeight, 1);
      return [(x * oldX / 100 + label.scroll.x - scroll.x) / area.x * 100,
        (y * oldY / 100 + label.scroll.y - scroll.y) / area.y * 100];
    }
    if (!shift) return [x, y];
    const area = travel(label);
    return [x + shift[0] * area.width / area.x, y + shift[1] * area.height / area.y];
  }

  function shown(label, point) {
    if (label.stale || label.occluded) return false;
    if (point.every(n => n >= -.01 && n <= 100.01)) return true;
    if (!label.witness) return false;
    const { width, height, x, y } = travel(label);
    const left = point[0] * x / 100, top = point[1] * y / 100;
    return left < width && left + label.shape.offsetWidth > 0 && top < height && top + label.shape.offsetHeight > 0;
  }

  function update(enabled, visible) {
    interactive = enabled;
    layer.hidden = !enabled && !(visible && labels().length);
    layer.inert = !enabled;
    layer.classList.toggle('interactive', enabled);
    place.hidden = !enabled;
    hint.hidden = !enabled || labels().length > 0;
    removeButton.hidden = !enabled || !selected;
    for (const label of labels()) {
      const point = position(label);
      const onScreen = shown(label, point);
      label.shape.classList.toggle('out-of-view', !onScreen);
      label.shape.inert = !onScreen || !!label.frozen;
      label.shape.classList.toggle('selected', enabled && label === selected);
      const activeEditor = enabled && label === editing;
      label.shape.classList.toggle('editing', activeEditor);
      positionNoteLabel(label.shape, point, activeEditor);
      label.editor.hidden = !enabled || label !== editing;
      label.handle.hidden = label.editor.hidden;
      if (!label.handle.hidden) label.shape.classList.toggle('move-handle-below', point[1] * travel(label).y / 100 < 44);
      label.value.tabIndex = enabled && onScreen && label !== editing ? 0 : -1;
    }
  }

  function untrack(label) {
    if (label.anchorId) tell('remove-anchor', { id: label.anchorId });
    label.anchorId = null;
    label.tracked = false;
    label.shift = null;
    label.scrollShift = undefined;
    label.projection = undefined;
    label.occluded = false;
    label.witness = undefined;
  }

  function track(label) {
    untrack(label);
    label.anchorId = crypto.randomUUID();
    tell('anchor', { id: label.anchorId, x: label.x, y: label.y, checkVisibility: true });
    marked(label.id);
  }

  function move(label, x, y) {
    label.x = pct(x) / 100;
    label.y = pct(y) / 100;
    positionNoteLabel(label.shape, [label.x * 100, label.y * 100], label === editing);
  }

  function remove(label) {
    if (label === editing) editing = null;
    if (label === selected) selected = null;
    untrack(label);
    annotations.splice(annotations.indexOf(label), 1);
    label.shape.remove();
    changed();
  }

  function finish() {
    if (!editing) return;
    const label = editing;
    editing = null;
    if (!label.text.trim()) remove(label);
    else changed();
  }

  function edit(label) {
    if (editing === label) return;
    finish();
    selected = editing = label;
    changed();
    label.editor.focus({ preventScroll: true });
  }

  function add(text, [x, y]) {
    const shape = template.content.firstElementChild.cloneNode(true);
    const value = shape.querySelector('.canvas-note-value');
    const editor = shape.querySelector('textarea');
    const handle = shape.querySelector('.text-move-handle');
    const label = { type: 'text', id: crypto.randomUUID(), shape, value, editor, handle, color: '#121212', text };
    shape.style.color = label.color;
    let drag, lastTap;
    editor.value = text;
    function syncText() {
      const current = editor.value;
      label.text = current;
      value.textContent = current.endsWith('\n') ? current + '\u200b' : current || 'Type here';
    }
    syncText();
    move(label, x, y);
    layer.append(shape);
    annotations.push(label);
    editor.oninput = () => {
      syncText();
      positionNoteLabel(shape, position(label), true);
      typed();
    };
    shape.onfocusout = event => { if (editing === label && !shape.contains(event.relatedTarget)) finish(); };
    editor.onkeydown = event => {
      if (event.isComposing || !(event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey))) return;
      event.preventDefault();
      finish();
      (shape.isConnected ? value : place).focus({ preventScroll: true });
    };
    value.onfocus = () => {
      if (selected === label) return;
      selected = label;
      changed();
    };
    value.ondblclick = () => edit(label);
    value.onpointerdown = handle.onpointerdown = event => {
      if (!interactive || !event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      const control = event.currentTarget;
      if (control === value) value.focus({ preventScroll: true });
      control.setPointerCapture(event.pointerId);
      const area = travel(label);
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, position: position(label), width: area.x, height: area.y };
    };
    value.onpointermove = handle.onpointermove = event => {
      if (event.pointerId !== drag?.id) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      if (!drag.moved) untrack(label);
      drag.moved = true;
      lastTap = null;
      move(label, drag.position[0] + dx / drag.width * 100, drag.position[1] + dy / drag.height * 100);
      if (editing === label) shape.classList.toggle('move-handle-below', label.y * drag.height < 44);
      moved();
    };
    value.onpointerup = event => {
      if (event.pointerId !== drag?.id) return;
      if (drag.moved) return;
      if (event.pointerType !== 'touch') return;
      if (lastTap && event.timeStamp - lastTap.time < 420 &&
          Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 24) {
        lastTap = null;
        edit(label);
      } else lastTap = { time: event.timeStamp, x: event.clientX, y: event.clientY };
    };
    value.onlostpointercapture = handle.onlostpointercapture = () => {
      if (drag?.moved) { track(label); changed(); }
      drag = null;
    };
    value.onkeydown = event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        return edit(label);
      }
      if (['Delete', 'Backspace', 'Escape'].includes(event.key)) {
        event.preventDefault();
        selected = null;
        if (event.key === 'Escape') changed();
        else remove(label);
        place.focus({ preventScroll: true });
        return;
      }
      moveWithKeys(event);
    };
    handle.onkeydown = moveWithKeys;
    function moveWithKeys(event) {
      const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!delta) return;
      event.preventDefault();
      const step = event.shiftKey ? 5 : 1;
      const [x, y] = position(label);
      move(label, x + delta[0] * step, y + delta[1] * step);
      track(label);
      changed();
    }
    return label;
  }

  function placeLabel(point) {
    finish();
    if (labels().length >= 20) return notify('This draft has 20 text labels. Delete one or send the note.');
    const label = add('', point);
    track(label);
    edit(label);
  }

  let tap;
  place.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    place.setPointerCapture(event.pointerId);
    tap = { id: event.pointerId, x: event.clientX, y: event.clientY };
  };
  place.onpointerup = event => {
    if (event.pointerId !== tap?.id) return;
    const distance = Math.hypot(event.clientX - tap.x, event.clientY - tap.y);
    tap = undefined;
    if (distance < 12) placeLabel(locate(event));
  };
  place.onpointercancel = place.onlostpointercapture = () => { tap = undefined; };
  place.onclick = event => {
    if (!event.detail) placeLabel([50, Math.min(90, 35 + labels().length * 5)]);
  };
  removeButton.onclick = () => {
    if (selected) remove(selected);
    place.focus({ preventScroll: true });
  };

  return {
    update, finish,
    inputActive: () => !!editing,
    freeze(ids) {
      for (const label of labels()) if (ids.has(label.id)) label.frozen = true;
      if (editing?.frozen) finish();
    },
    focus: () => place.focus({ preventScroll: true }),
    read(live = false, withWitness = false) {
      return labels().flatMap(label => {
        const point = position(label);
        const text = label.text.trim();
        if (label.stale || (live && label.frozen)) return [];
        if (live && text && label.witness?.context) return [{ text, position: [label.x * 100, label.y * 100], witness: label.witness }];
        if (!text || !shown(label, point)) return [];
        const witness = withWitness && label.witness;
        return [{ text, position: point.map(witness ? roundPosition : pct), ...(witness ? {
          witness: captureWitness(witness, label.projection, label.shift ?? [0, 0])
        } : {}) }];
      });
    },
    draft: () => labels().map(({ id, text, x, y, witness, stale }) =>
      ({ id, text: text.trim(), position: [x * 100, y * 100], witness, stale })).filter(label => label.text),
    visibleIds: () => labels().filter(label => label.text.trim() && shown(label, position(label))).map(label => label.id),
    anchorReady(entry) {
      const label = labels().find(item => item.anchorId === entry.id);
      if (label) {
        label.tracked = true;
        label.witness = entry.witness;
        label.occluded = entry.visible === false;
      }
      return !!label;
    },
    anchorMove(entry, projection) {
      const label = labels().find(item => item.anchorId === entry.id);
      if (!label) return;
      if (entry.missing === true) {
        if (label.witness) label.occluded = true;
        else untrack(label);
      } else if (Number.isFinite(entry.x) && Number.isFinite(entry.y)) {
        label.tracked = true;
        label.scrollShift = undefined;
        label.shift = [entry.x * 100, entry.y * 100];
        label.projection = projection;
        label.occluded = entry.visible === false;
      }
    },
    resetAnchors() {
      for (const label of labels()) {
        if (label.witness?.context) label.occluded = true;
        else { untrack(label); label.stale = true; }
      }
    },
    hideAnchors() {
      for (const label of labels()) {
        if (label.witness?.context) label.occluded = true;
        else label.stale = true;
      }
    },
    restoreAnchors() {
      for (const label of labels()) {
        if (label.witness?.context && !label.stale) tell('restore-anchor', { target: { ...label.witness, id: label.anchorId } });
      }
    },
    clear(ids) {
      for (const label of [...labels()]) if (!ids || ids.includes(label.id)) remove(label);
    },
    restore(saved, sameView = true) {
      for (const { id, text, position, witness, stale, scroll, viewport } of saved.slice(0, 20)) {
        const label = add(text, position);
        Object.assign(label, { id: id ?? label.id, witness, scroll, viewport, stale: stale || (!witness?.context && !sameView),
          occluded: !!witness?.context, anchorId: crypto.randomUUID() });
      }
      changed();
    }
  };
}
