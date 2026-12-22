import { box, caps, colors, defaultStyle, fractionalIndex, geometry, hitShape, normalizeStyle, rotatePoint,
  routePath, shapeKinds, simplify, markGeometry } from './canvas-engine.mjs';
import { hatchDefinitions, hatchId, paintShapes, paintSketch } from './canvas-render.mjs';
import { viewportMismatch } from './visual-patch.mjs';

const tools = [
  ['browse', 'Browse', 'I'], ['select', 'Select', 'V', 'M4 8V4h4m8 0h4v4m0 8v4h-4M8 20H4v-4'],
  ['draw', 'Mark', 'D'],
  ['highlight', 'Highlighter', 'H', 'm3 17 4-4 4 4-4 4H3zm6-6 8-8 4 4-8 8z'],
  ['erase', 'Eraser', 'E', 'm3 15 10-11 7 7-8 9H8zm5-5 8 8'],
  ['geo', 'Shapes', 'R', 'M3 3h18v18H3zM8 12h8m-4-4v8'],
  ['arrow', 'Arrow', 'A', 'M4 19c3-10 6-12 16-13m-6-3 6 3-4 6'],
  ['text', 'Text', 'T'],
  ['pin', 'Comment pin', 'C', 'M12 21s6-5 6-11-3-6-6-6-6 2-6 6 6 11 6 11zM10 10h4'],
  ['laser', 'Laser pointer', 'K', 'm3 21 9-9m1-4h8m-4-4v8m-3-7 6 6m0-6-6 6']
];
const kindNames = ['Rectangle', 'Rounded rectangle', 'Ellipse', 'Triangle', 'Diamond', 'Pill', 'Star', 'Callout', 'Check box', 'X box', 'Line'];
const colorNames = ['Vermilion', 'Ink black', 'Paper white', 'Cobalt', 'Emerald', 'Amber', 'Violet', 'Slate'];
const svg = 'http://www.w3.org/2000/svg';
const add = (tag, parent, properties = {}) => {
  const element = document.createElement(tag);
  Object.assign(element, properties);
  parent.append(element);
  return element;
};
const clean = value => Math.round(value * 100000) / 100000;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const center = b => [b.x + b.w / 2, b.y + b.h / 2];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const inputFocused = target => !!target?.closest?.('input, textarea, select, [contenteditable], dialog[open]');
const presets = [
  ['color', 'Color', colors, colorNames], ['opacity', 'Opacity', [.25, .5, .75, 1], ['25%', '50%', '75%', '100%']],
  ['dash', 'Stroke', ['draw', 'solid', 'dashed', 'dotted']], ['fill', 'Fill', ['none', 'semi', 'solid', 'pattern']],
  ['size', 'Size', ['s', 'm', 'l', 'xl'], ['S', 'M', 'L', 'XL']], ['font', 'Font', ['sans', 'serif', 'mono', 'draw']],
  ['align', 'Align', ['left', 'center', 'right']], ['startCap', 'Start cap', caps], ['endCap', 'End cap', caps]
];

export function createCanvasEditor({ wrap, dock, primary, preview, getRoute, getPins, onChange, browse, begin, sendLaser, canEdit, load, visualOffsets,
  simpleOnPhone = false, hideShape = () => false, onMarkStart = () => {} }) {
  const layer = add('div', wrap, { className: 'shape-layer' });
  const savedDrawings = document.getElementById('view-saved-drawings');
  const canvas = add('canvas', layer, { className: 'shape-canvas', tabIndex: -1 });
  canvas.setAttribute('aria-label', 'Annotation canvas');
  const ctx = canvas.getContext('2d');
  const inspector = add('div', layer, { className: 'shape-inspector', hidden: true });
  inspector.id = 'drawing-style';
  inspector.setAttribute('aria-label', 'Drawing style');
  const styleToggle = add('button', layer, { type: 'button', className: 'shape-style-toggle', textContent: 'Style', hidden: true });
  styleToggle.setAttribute('aria-controls', inspector.id);
  styleToggle.setAttribute('aria-expanded', 'false');
  function showStyle(open) {
    inspector.toggleAttribute('data-expanded', open);
    styleToggle.setAttribute('aria-expanded', String(open));
  }
  styleToggle.onclick = () => {
    const open = styleToggle.getAttribute('aria-expanded') === 'false';
    showPicker(false);
    showStyle(open);
    if (open) inspector.querySelector('select')?.focus({ preventScroll: true });
  };
  const picker = add('div', dock, { id: dock.id + '-shapes', className: 'drawing-popover shape-picker', hidden: true });
  const options = add('div', dock, { id: dock.id + '-options', className: 'drawing-popover drawing-options', hidden: true });
  const dimensions = add('output', layer, { className: 'shape-dimensions', hidden: true });
  const selection = new Set(), past = [], future = [], buttons = new Map(), fields = new Map(), lasers = new Map();
  const history = new Map();
  let base = new Map(), changes = new Map(), versions = new Map(), optimistic = new Map();
  const knownVersions = new Map();
  let tool = 'browse', kind = 'rect', route, frame, mouse, edit, clipboard, pass = false, hidden = false, gesture, guides = [];
  let lastLaser = 0, loading = 0, pendingStraight, stopped = false;
  const phone = simpleOnPhone ? matchMedia('(max-width: 650px), (pointer: coarse) and (max-height: 600px)') : null;
  let styles = {};
  try { styles = JSON.parse(localStorage.getItem('sitenote.canvasStyle') || '{}') || {}; } catch {}

  function view() {
    const { viewport, scroll } = preview.clientView();
    return { ...viewport, scrollX: scroll?.x || 0, scrollY: scroll?.y || 0, pageScroll: !!scroll && preview.isDirect(),
      dpr: Math.min(10, window.devicePixelRatio || 1) };
  }
  const anchor = v => ({ width: v.width, height: v.height, dpr: v.dpr, scrollX: v.scrollX * 100 / v.width, scrollY: v.scrollY * 100 / v.height,
    ...(v.pageScroll ? { pageScroll: true } : {}) });
  const point = event => { const bounds = canvas.getBoundingClientRect(); return [event.clientX - bounds.left, event.clientY - bounds.top]; };
  const percent = (p, v) => [p[0] * 100 / v.width, p[1] * 100 / v.height].map(clean);
  const canvasShapes = (includeHidden = false) => {
    const map = preview.hookConnected() ? new Map(base) : new Map();
    if (tool === 'browse' && preview.isDirect() && !preview.capturedView()) {
      const { viewport, scroll } = preview.clientView();
      const offsets = !scroll && visualOffsets();
      for (const [id, shape] of base) {
        if (scroll && shape.anchor.pageScroll && !viewportMismatch(shape.anchor, viewport)) map.set(id, shape);
        if (!scroll) {
          const offset = offsets.get(id);
          if (offset !== undefined) map.set(id, { ...shape, y: shape.y + offset });
        }
      }
    }
    for (const [id, shape] of changes) {
      if (shape) map.set(id, shape);
      else map.delete(id);
    }
    if (!includeHidden) for (const [id, shape] of map) {
      if (hideShape(shape)) map.delete(id);
    }
    return map;
  };
  function ordered(map = canvasShapes()) {
    return [...map.values()].sort((a, b) => a.z_index - b.z_index || a.id.localeCompare(b.id));
  }
  function pins(v = view()) {
    return Object.fromEntries(getPins().filter(item => routePath(item.route) === route).map(item => [item.id,
      item.live ? [item.live[0] * v.width / 100, item.live[1] * v.height / 100] :
        [(item.point[0] / 100 + (item.scroll?.x || 0) / item.viewport.width) * v.width - v.scrollX,
          (item.point[1] / 100 + (item.scroll?.y || 0) / item.viewport.height) * v.height - v.scrollY]]));
  }
  function changed() { onChange(); render(); updateInspector(); }
  function set(id, shape) {
    const original = base.get(id);
    if ((!original && !shape) || same(original, shape)) {
      changes.delete(id);
      versions.delete(id);
    } else {
      if (!versions.has(id)) versions.set(id, original?.version ?? knownVersions.get(id) ?? 0);
      changes.set(id, shape);
    }
  }
  function apply(next) {
    const visible = canvasShapes();
    const step = [...next].filter(([id, value]) => !same(visible.get(id) || null, value))
      .map(([id, value]) => [id, visible.get(id) || null, value]);
    if (!step.length) return;
    for (const [id, , value] of step) set(id, value);
    past.push(step);
    if (past.length > 100) past.shift();
    future.length = 0;
    changed();
  }
  function undo(redo = false) {
    const step = (redo ? future : past).pop();
    if (!step) return false;
    const visible = canvasShapes();
    for (const [id, before, after] of step) {
      const expected = redo ? before : after;
      const actual = visible.get(id) || null;
      const equivalent = (a, b) => {
        if (!a || !b) return a === b;
        const fields = ({ version, review_version, updated_at, created_at, author_role, author_id, deleted_at, ...rest }) => rest;
        return same(fields(a), fields(b));
      };
      if (equivalent(actual, expected)) set(id, redo ? after : before);
    }
    (redo ? past : future).push(step);
    selection.clear();
    changed();
    return true;
  }
  function brush() { return normalizeStyle(styles[tool] || defaultStyle); }
  function finishInput() {
    if (!edit) return;
    const { element, editor, shape, fresh, auto } = edit;
    edit = undefined;
    const text = element.value.trim();
    editor.remove();
    if (!text && fresh) return;
    const props = { ...shape.props, text: text || undefined };
    const next = { ...shape, props };
    if (text && auto) {
      const v = view();
      ctx.save();
      ctx.font = '18px system-ui';
      next.w = Math.min(90, Math.max(42, ...text.split('\n').map(line => ctx.measureText(line).width + 18)) * 100 / v.width);
      next.h = Math.min(90, Math.max(28, text.split('\n').length * 23 + 8) * 100 / v.height);
      ctx.restore();
    }
    apply([[shape.id, text || shape.type !== 'text' ? next : null]]);
  }
  function editText(shape, fresh = false, auto = false) {
    finishInput();
    const b = box(shape, view());
    const arrow = ['line', 'arrow'].includes(shape.type);
    const map = canvasShapes();
    const v = view();
    const pin = pins(v);
    const [cx, cy] = geometry(shape, v, map, id => pin[id]).center;
    const editor = add('div', layer, { className: 'shape-text-input' });
    const element = add('textarea', editor, { className: 'shape-text-editor', value: shape.props.text || '', maxLength: 500, rows: 2 });
    element.setAttribute('aria-label', arrow ? 'Arrow label' : 'Drawing text');
    const width = Math.min(v.width, arrow ? 180 : Math.max(60, b.w));
    const height = arrow || auto ? 36 : Math.max(36, b.h);
    function positionEditor(left, top) {
      editor.style.left = left + 'px';
      editor.style.top = top + 'px';
      editor.classList.toggle('move-handle-below', top < 44);
    }
    positionEditor(clamp(cx - width / 2, 0, v.width - width), Math.max(0, cy - height / 2));
    Object.assign(editor.style, { width: width + 'px', height: height + 'px' });
    Object.assign(element.style, { textAlign: shape.props.style.align, color: shape.props.style.color });
    edit = { element, editor, shape, fresh, auto };
    element.oninput = onChange;
    editor.onfocusout = event => { if (!editor.contains(event.relatedTarget)) finishInput(); };
    element.onkeydown = event => {
      if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
        event.preventDefault();
        finishInput();
        canvas.focus({ preventScroll: true });
      }
    };
    if (shape.type === 'text') {
      const handle = document.getElementById('text-shape-template').content.querySelector('.text-move-handle').cloneNode(true);
      handle.hidden = false;
      editor.append(handle);
      let drag;
      function origin() {
        return { shape: edit.shape, left: parseFloat(editor.style.left), top: parseFloat(editor.style.top) };
      }
      function moveText(start, dx, dy) {
        const current = view();
        const left = clamp(start.left + dx, 0, current.width - width);
        const top = clamp(start.top + dy, 0, current.height - height);
        const [x, y] = percent([left - start.left, top - start.top], current);
        edit.shape = { ...start.shape, x: start.shape.x + x, y: start.shape.y + y };
        positionEditor(left, top);
      }
      handle.onpointerdown = event => {
        if (!edit || !canEdit() || !event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        handle.setPointerCapture(event.pointerId);
        drag = { ...origin(), pointer: event.pointerId, x: event.clientX, y: event.clientY };
      };
      handle.onpointermove = event => {
        if (!edit || event.pointerId !== drag?.pointer) return;
        moveText(drag, event.clientX - drag.x, event.clientY - drag.y);
      };
      handle.onlostpointercapture = () => { drag = undefined; onChange(); };
      handle.onkeydown = event => {
        const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
        if (!delta || !edit || !canEdit()) return;
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        moveText(origin(), delta[0] * step, delta[1] * step);
        onChange();
      };
    }
    if (!phone?.matches) element.focus();
  }
  function setTool(next, quiet = false) {
    if (stopped || (!quiet && (phone?.matches || (!canEdit() && next !== 'browse')))) return;
    if (next === 'browse' && !quiet) { void browse(); return; }
    if (!quiet) finishInput();
    gesture = undefined;
    guides = [];
    pendingStraight = undefined;
    tool = next;
    pass = false;
    layer.classList.remove('temporary-interact');
    if (next !== 'select') selection.clear();
    layer.classList.toggle('drawing-active', !['browse', 'pin'].includes(next));
    canvas.tabIndex = ['browse', 'pin'].includes(next) ? -1 : 0;
    for (const [name, button] of buttons) {
      const active = name === (next === 'line' ? 'geo' : next);
      button.setAttribute('aria-pressed', String(active));
    }
    more.classList.toggle('has-selected-tool', [...buttons].some(([name, button]) => name === next && options.contains(button)));
    if (!quiet) {
      begin(next);
      preview.setMode(next === 'pin' ? 'pin' : 'vector', true);
      if (next === 'pin') preview.focusText();
      else canvas.focus({ preventScroll: true });
    }
    closePopovers();
    showStyle(false);
    updateInspector();
    render();
  }
  function toolButton(parent, title, d, label) {
    const button = add('button', parent, { className: 'button', type: 'button', title });
    const icon = document.createElementNS(svg, 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg, 'path');
    path.setAttribute('d', d);
    icon.append(path);
    button.append(icon);
    if (label) add('span', button, { textContent: label });
    return button;
  }
  for (const [id, title, key, d] of tools) {
    const original = primary[id];
    if (original) {
      original.dataset.tool = id;
      original.setAttribute('aria-keyshortcuts', key);
      continue;
    }
    const inline = id === 'geo' || id === 'arrow';
    const button = toolButton(inline ? dock : options, title + ' (' + key + ')', d, id !== 'arrow' && title);
    button.setAttribute('aria-label', title);
    button.setAttribute('aria-keyshortcuts', key);
    button.setAttribute('aria-pressed', 'false');
    button.dataset.tool = id;
    buttons.set(id, button);
    button.onclick = () => setTool(id);
  }
  const shapes = buttons.get('geo');
  const more = toolButton(dock, 'More drawing tools', 'M4 12h.01 M12 12h.01 M20 12h.01');
  more.querySelector('path').setAttribute('stroke-width', '3');
  more.id = dock.id + '-more';
  more.setAttribute('aria-label', 'More drawing tools');
  shapes.setAttribute('aria-controls', picker.id);
  more.setAttribute('aria-controls', options.id);
  // Keep each disclosure and its choices together in the tab order.
  shapes.after(picker);
  more.after(options);
  shapes.onclick = () => {
    showMore(false);
    showPicker(picker.hidden);
    if (!picker.hidden) {
      const current = tool === 'line' ? shapeKinds.length : shapeKinds.indexOf(kind);
      for (const [index, choice] of [...picker.querySelectorAll('button')].entries()) {
        choice.setAttribute('aria-pressed', String(index === current && (tool === 'geo' || tool === 'line')));
      }
      picker.querySelectorAll('button')[Math.max(0, current)].focus();
    }
  };
  more.onclick = () => {
    showPicker(false);
    showMore(options.hidden);
    if (!options.hidden) {
      const first = options.querySelector('[aria-pressed="true"]') || options.querySelector('button');
      first.focus();
    }
  };
  function showPicker(open) {
    picker.hidden = !open;
    shapes.setAttribute('aria-expanded', String(open));
    if (open) fitPopover(picker);
  }
  function showMore(open) {
    options.hidden = !open;
    more.setAttribute('aria-expanded', String(open));
    if (open) fitPopover(options);
  }
  function fitPopover(popover) {
    const anchor = popover.offsetParent?.getBoundingClientRect();
    if (!anchor) return;
    const top = window.visualViewport?.offsetTop ?? 0;
    popover.style.setProperty('--popover-room', Math.max(0, Math.floor(anchor.top - top - 16)) + 'px');
  }
  function fitOpenPopover() {
    const open = !picker.hidden ? picker : !options.hidden ? options : null;
    if (open) fitPopover(open);
  }
  window.addEventListener('resize', fitOpenPopover);
  window.visualViewport?.addEventListener('resize', fitOpenPopover);
  showPicker(false);
  showMore(false);
  function closePopovers() {
    if (!picker.hidden) showPicker(false);
    if (!options.hidden) showMore(false);
  }
  function dismissOutside(event) {
    if (!dock.contains(event.target)) closePopovers();
  }
  document.addEventListener('pointerdown', dismissOutside);
  dock.addEventListener('focusout', event => {
    if (event.relatedTarget && !dock.contains(event.relatedTarget)) closePopovers();
    else if (!event.relatedTarget) requestAnimationFrame(() => {
      if (document.activeElement === preview.frame) closePopovers();
    });
  });
  dock.addEventListener('keydown', event => {
    const open = !picker.hidden ? picker : !options.hidden ? options : null;
    if (!open) return;
    if (event.key === 'Escape') {
      const trigger = open === picker ? shapes : more;
      closePopovers();
      trigger.focus({ preventScroll: true });
    } else {
      const choices = [...open.querySelectorAll('button')];
      const index = choices.indexOf(event.target);
      if (index < 0) return;
      const columns = getComputedStyle(open).gridTemplateColumns.split(' ').length;
      const step = { ArrowUp: -columns, ArrowDown: columns, ArrowLeft: -1, ArrowRight: 1 }[event.key];
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 :
        step === undefined ? undefined : index + step;
      if (next === undefined) return;
      choices[clamp(next, 0, choices.length - 1)].focus();
    }
    event.preventDefault();
    event.stopPropagation();
  });
  layer.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || inputFocused(event.target) && !inspector.contains(event.target)) return;
    if (!inspector.hasAttribute('data-expanded')) return;
    showStyle(false);
    styleToggle.focus({ preventScroll: true });
    event.preventDefault();
    event.stopPropagation();
  });
  for (const [i, name] of kindNames.entries()) {
    const button = add('button', picker, { className: 'button', type: 'button', textContent: name });
    button.onclick = () => { kind = shapeKinds[i] || 'rect'; setTool(i === shapeKinds.length ? 'line' : 'geo'); };
  }
  for (const [property, title, values, labels] of presets) {
    const label = add('label', inspector, { textContent: title });
    const field = add('select', label, { title });
    for (const [i, value] of values.entries()) add('option', field, { value: String(value),
      textContent: labels?.[i] || value[0].toUpperCase() + value.slice(1) });
    field.onchange = () => styleChange(property, values[field.selectedIndex]);
    fields.set(property, { label, field });
  }
  const halo = add('label', inspector, { textContent: 'Auto-contrast' });
  const haloInput = add('input', halo, { type: 'checkbox', checked: true });
  haloInput.onchange = () => styleChange('halo', haloInput.checked);
  const fillPreview = document.createElementNS(svg, 'svg');
  fillPreview.setAttribute('aria-hidden', 'true');
  fillPreview.setAttribute('viewBox', '0 0 26 10');
  fillPreview.classList.add('shape-fill-preview');
  fields.get('fill').label.append(fillPreview);
  function styleChange(name, value) {
    const map = canvasShapes();
    if (selection.size) {
      apply([...selection].flatMap(id => {
        const shape = map.get(id);
        return shape ? [[id, { ...shape, props: { ...shape.props, style: { ...shape.props.style, [name]: value } } }]] : [];
      }));
    } else {
      styles[tool] = { ...brush(), [name]: value };
      try { localStorage.setItem('sitenote.canvasStyle', JSON.stringify(styles)); } catch {}
      updateInspector();
    }
  }
  function updateInspector() {
    const map = canvasShapes();
    const selected = [...selection].map(id => map.get(id)).filter(Boolean);
    inspector.hidden = ['browse', 'pin', 'erase', 'laser'].includes(tool) || (tool === 'select' && !selected.length);
    styleToggle.hidden = inspector.hidden;
    const style = selected[0]?.props.style || brush();
    for (const [property, { label, field }] of fields) {
      field.value = style[property];
      label.hidden = property === 'fill' ? !(tool === 'geo' || selected.some(s => s.type === 'geo')) :
        ['font', 'align'].includes(property) ? !(tool === 'text' || selected.some(s => s.type === 'text' || s.props.text)) :
        property.endsWith('Cap') ? !(tool === 'arrow' || selected.some(s => s.type === 'arrow')) : false;
    }
    haloInput.checked = style.halo;
    fillPreview.replaceChildren();
    if (style.fill === 'pattern') {
      const rect = document.createElementNS(svg, 'rect');
      rect.setAttribute('width', '26');
      rect.setAttribute('height', '10');
      rect.setAttribute('fill', 'url(#' + hatchId(style.color, style.size) + ')');
      fillPreview.append(hatchDefinitions([style]), rect);
    }
    fillPreview.classList.toggle('has-fill-preview', style.fill === 'pattern');
  }

  function handles(map, v) {
    const selected = [...selection].map(id => map.get(id)).filter(Boolean);
    if (!selected.length) return;
    const parts = selected.map(shape => box(shape, v));
    const left = Math.min(...parts.map(b => b.x)), top = Math.min(...parts.map(b => b.y));
    const b = { x: left, y: top, w: Math.max(...parts.map(b => b.x + b.w)) - left,
      h: Math.max(...parts.map(b => b.y + b.h)) - top };
    const angle = selected.length === 1 ? selected[0].rotation : 0;
    const h = [[0, 0], [.5, 0], [1, 0], [1, .5], [1, 1], [.5, 1], [0, 1], [0, .5]].map(([x, y]) => ({
      x, y, point: rotatePoint([b.x + x * b.w, b.y + y * b.h], center(b), angle)
    }));
    h.push({ part: 'rotate', point: rotatePoint([b.x + b.w / 2, b.y - 24], center(b), angle) });
    if (selected.length === 1 && ['line', 'arrow'].includes(selected[0].type)) {
      const ends = geometry(selected[0], v, map, id => pins(v)[id]).curve;
      for (const [i, part] of ['start', 'bend', 'end'].entries()) h.unshift({ part, point: ends[i] });
    }
    return { b, angle, h, selected };
  }

  function target(p, map, v, magnetic = false, skip) {
    const currentPins = pins(v);
    return ordered(map).reverse().find(shape => shape.id !== skip &&
      (!magnetic || ['geo', 'text'].includes(shape.type)) &&
      (hitShape(p, shape, v, map, id => currentPins[id]) ||
        (magnetic && hitShape(p, { ...shape, props: { ...shape.props, style: { ...shape.props.style, fill: 'semi' } } }, v, map))));
  }
  function bind(p, v, map, id) {
    for (const [pinId, location] of Object.entries(pins(v))) {
      if (Math.hypot(p[0] - location[0], p[1] - location[1]) < 17) return { id: pinId, kind: 'pin', x: .5, y: .5 };
    }
    const hit = target(p, map, v, true, id);
    if (!hit) return;
    const b = box(hit, v);
    const [x, y] = rotatePoint(p, center(b), -hit.rotation);
    return { id: hit.id, kind: 'shape', x: clamp((x - b.x) / (b.w || 1), 0, 1), y: clamp((y - b.y) / (b.h || 1), 0, 1) };
  }
  function rectangle(a, b, v) {
    const left = Math.min(a[0], b[0]), top = Math.min(a[1], b[1]);
    const [x, y] = percent([left, top], v);
    const [w, h] = percent([Math.max(1, Math.abs(b[0] - a[0])), Math.max(1, Math.abs(b[1] - a[1]))], v);
    return { x, y, w, h };
  }
  function create(p, v) {
    return { id: crypto.randomUUID(), route_path: route, type: tool, geo_kind: tool === 'geo' ? kind : null,
      seed: crypto.getRandomValues(new Int32Array(1))[0], rotation: 0, z_index: fractionalIndex(ordered().at(-1)?.z_index),
      group_id: null, ...rectangle(p, p, v), props: { style: brush() }, anchor: anchor(v) };
  }
  function shapeAt(g, p, event, final = false) {
    const { shape, v } = g;
    let a = g.start, b = p;
    const props = { ...shape.props };
    if (shape.type === 'draw' || shape.type === 'highlight') {
      let points = g.points;
      if (event.shiftKey) points = [points[0], [p[0], shape.type === 'highlight' ? a[1] : p[1], .5]];
      if (final) {
        points = simplify(points, .8);
        if (points.length > 256) points = Array.from({ length: 256 }, (_, i) => points[Math.round(i * (points.length - 1) / 255)]);
      }
      a = [Math.min(...points.map(i => i[0])), Math.min(...points.map(i => i[1]))];
      b = [Math.max(...points.map(i => i[0])), Math.max(...points.map(i => i[1]))];
      props.points = points.map(([x, y, pressure]) =>
        [clean((x - a[0]) / Math.max(b[0] - a[0], 1)), clean((y - a[1]) / Math.max(b[1] - a[1], 1)), pressure]);
    } else if (shape.type === 'line' || shape.type === 'arrow') {
      if (event.shiftKey) {
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]), step = Math.PI / 12;
        const angle = Math.round(Math.atan2(b[1] - a[1], b[0] - a[0]) / step) * step;
        b = [a[0] + length * Math.cos(angle), a[1] + length * Math.sin(angle)];
      }
      props.start = a.map((x, i) => x > b[i] ? 1 : 0);
      props.end = b.map((x, i) => x > a[i] ? 1 : 0);
      if (shape.type === 'arrow') {
        props.startBinding = g.startBinding;
        props.endBinding = bind(b, v, g.map, shape.id);
      }
    } else {
      if (shape.type === 'geo' && event.shiftKey) {
        const size = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
        b = b.map((n, i) => a[i] + (n < a[i] ? -1 : 1) * size);
      }
      if (event.altKey) a = a.map((n, i) => 2 * n - b[i]);
      if (shape.type === 'text') {
        if (Math.abs(b[0] - a[0]) < 6) b = [a[0] + 130, a[1] + 34];
        else if (Math.abs(b[1] - a[1]) < 28) b = [b[0], a[1] + 34];
      }
    }
    return { ...shape, ...rectangle(a, b, v), props };
  }

  function modify(g, p, event) {
    const { v, start, handle, handles: group, map } = g;
    const delta = p.map((n, i) => n - start[i]);
    const { selected, b, angle } = group;
    const c = center(b);
    guides = [];
    if (handle?.part === 'rotate') {
      let theta = Math.atan2(p[1] - c[1], p[0] - c[0]) - Math.atan2(start[1] - c[1], start[0] - c[0]);
      if (event.shiftKey) theta = Math.round((angle + theta) / (Math.PI / 12)) * Math.PI / 12 - angle;
      return selected.map(shape => {
        const bounds = box(shape, v), middle = center(bounds);
        const moved = rotatePoint(middle, c, theta);
        const [x, y] = percent(moved.map((n, i) => n - middle[i]), v);
        return { ...shape, x: shape.x + x, y: shape.y + y, rotation: (shape.rotation + theta) % (Math.PI * 2) };
      });
    }
    if (['bend', 'start', 'end'].includes(handle?.part)) {
      const shape = selected[0], b = box(shape, v);
      const [x, y] = rotatePoint(p, center(b), -shape.rotation);
      const props = { ...shape.props, [handle.part]: [(x - b.x) / b.w, (y - b.y) / b.h] };
      if (handle.part !== 'bend') props[handle.part + 'Binding'] = shape.type === 'arrow' ? bind(p, v, map, shape.id) : undefined;
      return [{ ...shape, props }];
    }
    function snap(coord, targets, axis) {
      const nearest = targets.reduce((best, test) => Math.abs(test - coord) < Math.abs(best - coord) ? test : best, Infinity);
      if (Math.abs(nearest - coord) < 5) { guides.push([axis, nearest]); return nearest; }
      return coord;
    }
    const axes = [[], []];
    for (const shape of map.values()) {
      if (selection.has(shape.id)) continue;
      const q = box(shape, v);
      axes[0].push(q.x, q.x + q.w / 2, q.x + q.w);
      axes[1].push(q.y, q.y + q.h / 2, q.y + q.h);
    }
    if (!handle) {
      for (const [axis, values] of [[0, [b.x, c[0], b.x + b.w]], [1, [b.y, c[1], b.y + b.h]]]) {
        for (const value of values) {
          const moved = value + delta[axis];
          const stop = snap(moved, axes[axis], axis);
          if (stop !== moved) { delta[axis] += stop - moved; break; }
        }
      }
      const [x, y] = percent(delta, v);
      return selected.map(shape => ({ ...shape, x: shape.x + x, y: shape.y + y }));
    }
    const local = rotatePoint(p, c, -angle);
    const [u, z] = [handle.x, handle.y];
    let left = b.x, top = b.y, right = b.x + b.w, bottom = b.y + b.h;
    if (u === 0) left = Math.min(right - 6, snap(local[0], axes[0], 0));
    if (u === 1) right = Math.max(left + 6, snap(local[0], axes[0], 0));
    if (z === 0) top = Math.min(bottom - 6, snap(local[1], axes[1], 1));
    if (z === 1) bottom = Math.max(top + 6, snap(local[1], axes[1], 1));
    if (event.altKey) {
      if (u === 0) right = 2 * c[0] - left;
      if (u === 1) left = 2 * c[0] - right;
      if (z === 0) bottom = 2 * c[1] - top;
      if (z === 1) top = 2 * c[1] - bottom;
    }
    let scaleX = (right - left) / b.w, scaleY = (bottom - top) / b.h;
    if (event.shiftKey) {
      const scale = u === .5 ? scaleY : z === .5 ? scaleX : Math.min(scaleX, scaleY);
      const dw = (right - left) - b.w * scale, dh = (bottom - top) - b.h * scale;
      left += dw * (event.altKey ? .5 : 1 - u);
      top += dh * (event.altKey ? .5 : 1 - z);
      scaleX = scaleY = scale;
    }
    return selected.map(shape => {
      const q = box(shape, v);
      const width = q.w * scaleX, height = q.h * scaleY;
      const target = rotatePoint([left + (q.x - b.x) * scaleX + width / 2, top + (q.y - b.y) * scaleY + height / 2], c, angle);
      const [x, y] = percent([target[0] - width / 2 - q.x, target[1] - height / 2 - q.y], v);
      return { ...shape, x: shape.x + x, y: shape.y + y, w: shape.w * scaleX, h: shape.h * scaleY };
    });
  }

  function erase(g, p) {
    const a = g.last || g.start;
    const steps = Math.min(100, Math.ceil(Math.hypot(a[0] - p[0], a[1] - p[1]) / 5));
    const currentPins = pins(g.v);
    for (let i = 0; i <= steps; i++) {
      const t = i / (steps || 1), position = a.map((n, axis) => n + t * (p[axis] - n));
      for (const shape of g.map.values()) {
        if (hitShape(position, shape, g.v, g.map, id => currentPins[id])) g.erased.add(shape.id);
      }
    }
    g.last = p;
  }
  function trail(id, routeName, p) {
    if (routeName !== route) return;
    const live = lasers.get(id) || [];
    live.push({ p, at: performance.now() });
    lasers.set(id, live.slice(-60));
    render();
  }
  function laser(p, v) {
    const pos = percent(p, v).map(x => clamp(x, 0, 100));
    trail('self', route, pos);
    const now = performance.now();
    if (now - lastLaser >= 34) { lastLaser = now; sendLaser({ type: 'laser:point', route_path: route, point: pos }); }
  }
  canvas.onpointerdown = event => {
    if (gesture || pass || stopped || !canEdit() || event.button !== 0 || event.isPrimary === false) return;
    const v = view();
    if (!v.width || !v.height) return;
    finishInput();
    const p = point(event), map = canvasShapes();
    const g = { id: event.pointerId, start: p, last: p, v, map, kind: tool, point: p };
    const hitText = tool === 'text' ? target(p, map, v) : undefined;
    if (tool === 'select') {
      const group = handles(map, v);
      const handle = group?.h.find(h => Math.hypot(h.point[0] - p[0], h.point[1] - p[1]) <= 8);
      if (handle) Object.assign(g, { handles: group, handle });
      else {
        const hit = target(p, map, v);
        if (!event.shiftKey && !selection.has(hit?.id)) selection.clear();
        if (hit) {
          for (const shape of map.values()) {
            if (shape.id !== hit.id && (!hit.group_id || shape.group_id !== hit.group_id)) continue;
            if (event.shiftKey && selection.has(shape.id)) selection.delete(shape.id);
            else selection.add(shape.id);
          }
          g.handles = handles(map, v);
        } else g.marquee = true;
      }
    } else if (hitText?.type === 'text') {
      choose([hitText.id]);
      g.handles = handles(map, v);
      g.textShape = hitText;
    } else if (tool === 'erase') {
      g.erased = new Set();
      erase(g, p);
    } else if (tool === 'laser') laser(p, v);
    else if (['geo', 'line', 'text', 'arrow', 'draw', 'highlight'].includes(tool)) {
      onMarkStart(percent(p, v));
      g.shape = create(p, v);
      g.points = [[...p, event.pointerType === 'pen' ? clamp(event.pressure, .05, 1) : .65]];
      if (tool === 'arrow') g.startBinding = bind(p, v, map, g.shape.id);
    } else return;
    gesture = g;
    canvas.setPointerCapture(event.pointerId);
    canvas.focus({ preventScroll: true });
    event.preventDefault();
    updateInspector();
    render();
  };
  canvas.onpointermove = event => {
    mouse = point(event);
    if (event.pointerId !== gesture?.id) return;
    const g = gesture;
    g.point = mouse;
    if (g.kind === 'laser') laser(mouse, g.v);
    else if (g.erased) erase(g, mouse);
    else if (g.handles) g.preview = modify(g, mouse, event);
    else if (g.shape) {
      const distance = Math.hypot(mouse[0] - g.last[0], mouse[1] - g.last[1]);
      if (distance > .5 && ['draw', 'highlight'].includes(g.kind)) {
        const pressure = event.pointerType === 'pen' && event.pressure > 0 ? event.pressure : clamp(.9 - distance * .025, .22, .9);
        if (g.points.length < 4000) g.points.push([...mouse, clean(pressure)]);
        g.last = mouse;
      }
      // Record every input point/pressure above. Only the display needs the
      // normalized transient outline; pointerup commits directly from g.points.
      if (g.kind === 'draw' || g.kind === 'highlight') {
        g.inkPending = true;
        g.shiftKey = event.shiftKey;
      } else g.preview = [shapeAt(g, mouse, event)];
    }
    render();
  };
  function release(event, cancel = false) {
    if (event.pointerId !== gesture?.id) return;
    const g = gesture;
    const p = point(event);
    gesture = undefined;
    guides = [];
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    const distance = Math.hypot(g.start[0] - p[0], g.start[1] - p[1]);
    if (!cancel) {
      if (g.erased?.size) apply([...g.erased].map(id => [id, null]));
      if (g.handles && distance >= (g.textShape ? 4 : 1)) apply(modify(g, p, event).map(shape => [shape.id, shape]));
      else if (g.textShape) editText(g.textShape);
      if (g.marquee && distance > 6) {
        for (const shape of g.map.values()) {
          const { bounds: b } = geometry(shape, g.v, g.map);
          if (b.x + b.w >= Math.min(g.start[0], p[0]) && b.x <= Math.max(g.start[0], p[0]) &&
              b.y + b.h >= Math.min(g.start[1], p[1]) && b.y <= Math.max(g.start[1], p[1])) selection.add(shape.id);
        }
      }
      if (g.shape) {
        const shape = shapeAt(g, p, event, true);
        if (shape.type === 'text') editText(shape, true, distance < 6);
        else if (distance >= 6 || shape.type === 'draw' || (shape.type === 'highlight' && g.points.length > 1)) {
          if (event.shiftKey && shape.type === 'draw' && distance < 6) {
            if (pendingStraight) {
              g.start = pendingStraight;
              g.points = [[...pendingStraight, .5], [...p, .5]];
              const line = shapeAt(g, p, event, true);
              apply([[line.id, line]]);
              pendingStraight = undefined;
            } else pendingStraight = p;
          } else apply([[shape.id, shape]]);
        }
      }
    }
    dimensions.hidden = true;
    updateInspector();
    render();
  }
  canvas.onpointerup = event => release(event);
  canvas.onpointercancel = canvas.onlostpointercapture = event => release(event, true);
  canvas.ondblclick = event => {
    if (tool !== 'select') return;
    const v = view(), map = canvasShapes(), p = point(event);
    const h = handles(map, v);
    if (h?.h.some(handle => handle.part === 'bend' && Math.hypot(p[0] - handle.point[0], p[1] - handle.point[1]) < 8)) {
      const shape = h.selected[0], props = { ...shape.props };
      delete props.bend;
      apply([[shape.id, { ...shape, props }]]);
      return;
    }
    const selected = target(p, map, v) || ordered(map).reverse().find(shape => {
      const b = box(shape, v);
      return shape.type === 'geo' && p[0] >= b.x && p[0] <= b.x + b.w && p[1] >= b.y && p[1] <= b.y + b.h;
    });
    if (selected && ['text', 'geo', 'line', 'arrow'].includes(selected.type)) editText(selected);
  };

  function render() {
    const locked = preview.capturedView();
    for (const [name, button] of buttons) {
      const disabled = name !== 'browse' && locked;
      if (button.disabled !== disabled) button.disabled = disabled;
      if (name === 'browse' && locked && button.getAttribute('aria-pressed') !== 'false') button.setAttribute('aria-pressed', 'false');
    }
    if (more.disabled !== locked) more.disabled = locked;
    if (locked) closePopovers();
    const hideSaved = stopped || preview.hookConnected() || !base.size || route !== routePath(getRoute());
    if (savedDrawings.hidden !== hideSaved) savedDrawings.hidden = hideSaved;
    const hideTools = stopped || !!phone?.matches || !preview.isReady();
    if (hideTools !== dock.hidden) {
      dock.hidden = hideTools;
      if (hideTools) closePopovers();
    }
    frame ??= requestAnimationFrame(() => {
      frame = undefined;
      const v = view();
      if (!v.width || !v.height || stopped) return;
      const ratio = Math.min(2, v.dpr, 1800 / Math.max(v.width, v.height));
      const [width, height] = [Math.ceil(v.width * ratio), Math.ceil(v.height * ratio)];
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, v.width, v.height);
      if (gesture?.inkPending) {
        gesture.preview = [shapeAt(gesture, gesture.point, gesture)];
        gesture.inkPending = false;
      }
      const shapes = canvasShapes(true), pin = pins(v);
      for (const shape of gesture?.preview || []) shapes.set(shape.id, shape);
      if (route !== routePath(getRoute())) return;
      // Keep the full map for visible arrows bound to a resolved drawing.
      const included = new Set([...shapes.values()].filter(shape => !hideShape(shape)).map(shape => shape.id));
      if (!hidden) paintShapes(ctx, shapes, v, id => pin[id], gesture?.erased, included);
      if (!hidden && tool === 'select') {
        const group = handles(new Map([...shapes].filter(([id]) => included.has(id))), v);
        if (group) {
          const { h } = group;
          ctx.beginPath();
          for (const [i, handle] of h.filter(item => !item.part).entries()) i ? ctx.lineTo(...handle.point) : ctx.moveTo(...handle.point);
          ctx.closePath();
          ctx.strokeStyle = '#171717';
          ctx.lineWidth = 1;
          ctx.stroke();
          const top = h.find(handle => handle.x === .5 && handle.y === 0);
          const rotation = h.find(handle => handle.part === 'rotate');
          ctx.beginPath();
          ctx.moveTo(...top.point);
          ctx.lineTo(...rotation.point);
          ctx.stroke();
          for (const { part, point: [x, y] } of h) {
            ctx.fillStyle = part === 'bend' ? '#171717' : '#fff';
            ctx.fillRect(x - 3.5, y - 3.5, 7, 7);
            ctx.strokeRect(x - 3.5, y - 3.5, 7, 7);
          }
        }
        if (gesture?.marquee) {
          const a = gesture.start, b = gesture.point;
          ctx.fillStyle = '#0001';
          ctx.fillRect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
          ctx.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
        }
      }
      ctx.strokeStyle = '#2229';
      ctx.lineWidth = 1;
      for (const [axis, value] of guides) {
        ctx.beginPath();
        ctx.moveTo(axis ? 0 : value, axis ? value : 0);
        ctx.lineTo(axis ? v.width : value, axis ? value : v.height);
        ctx.stroke();
      }
      const drawing = gesture?.shape && gesture.preview?.[0];
      const hideDimensions = drawing?.type !== 'geo';
      if (dimensions.hidden !== hideDimensions) dimensions.hidden = hideDimensions;
      if (!dimensions.hidden) {
        const b = box(drawing, v);
        dimensions.value = Math.round(b.w) + ' × ' + Math.round(b.h);
        dimensions.style.left = clamp(b.x + b.w + 6, 0, v.width - 70) + 'px';
        dimensions.style.top = Math.max(0, b.y + b.h + 6) + 'px';
      }
      const magnetic = drawing?.props.endBinding;
      if (magnetic) {
        const b = shapes.get(magnetic.id) && box(shapes.get(magnetic.id), v);
        if (b) ctx.strokeRect(b.x - 2, b.y - 2, b.w + 4, b.h + 4);
        else if (pin[magnetic.id]) {
          ctx.beginPath(); ctx.arc(...pin[magnetic.id], 12, 0, Math.PI * 2); ctx.stroke();
        }
      }
      const now = performance.now();
      for (const [id, points] of lasers) {
        const live = points.filter(item => now - item.at < 1200);
        if (!live.length) { lasers.delete(id); continue; }
        ctx.save();
        ctx.strokeStyle = '#E5484D'; ctx.lineWidth = 3; ctx.lineCap = 'round';
        for (const [i, { p, at }] of live.entries()) {
          const before = live[i - 1]?.p || [p[0] - .05, p[1]];
          ctx.globalAlpha = 1 - (now - at) / 1200;
          ctx.beginPath();
          ctx.moveTo(before[0] * v.width / 100, before[1] * v.height / 100);
          ctx.lineTo(p[0] * v.width / 100, p[1] * v.height / 100);
          ctx.stroke();
        }
        ctx.restore();
        render();
      }
    });
  }

  savedDrawings.onclick = () => {
    if (savedDrawings.hidden) return;
    paintSketch(document.getElementById('saved-drawings-canvas'), [...base.values()], base.values().next().value.anchor);
    document.getElementById('saved-drawings-dialog').showModal();
  };

  function choose(ids) {
    selection.clear();
    for (const id of ids) selection.add(id);
    updateInspector();
    render();
  }
  function duplicate(source) {
    if (!source.length) return;
    const v = view(), [x, y] = percent([12, 12], v);
    const ids = new Map(source.map(shape => [shape.id, crypto.randomUUID()]));
    const groups = new Map();
    let z = ordered().at(-1)?.z_index ?? 0;
    const copies = source.map(shape => {
      if (shape.group_id && !groups.has(shape.group_id)) groups.set(shape.group_id, crypto.randomUUID());
      const props = { ...shape.props };
      for (const key of ['startBinding', 'endBinding']) {
        if (ids.has(props[key]?.id)) props[key] = { ...props[key], id: ids.get(props[key].id) };
      }
      return { ...shape, id: ids.get(shape.id), x: shape.x + x, y: shape.y + y, z_index: ++z, props,
        route_path: route, group_id: groups.get(shape.group_id) || null };
    });
    apply(copies.map(shape => [shape.id, shape]));
    choose(copies.map(shape => shape.id));
  }
  function keys(event) {
    if (stopped || phone?.matches || event.defaultPrevented || inputFocused(event.target) ||
        event.isComposing || document.querySelector('dialog[open]')) return;
    const key = event.key.toLowerCase(), command = event.ctrlKey || event.metaKey;
    if (key === 'i' && !command && !event.altKey && (preview.capturedView() || (canEdit() && preview.isReady()))) {
      if (dock.contains(event.target) && (!picker.hidden || !options.hidden)) return;
      setTool('browse');
      event.preventDefault();
      return;
    }
    if (!canEdit() || !preview.isReady()) return;
    if (dock.contains(event.target) && (!picker.hidden || !options.hidden)) return;
    if (key === 'alt' && preview.hookConnected() && !gesture && !['browse', 'pin'].includes(tool)) {
      pass = true;
      layer.classList.add('temporary-interact');
      preview.setMode('browse', true);
      return;
    }
    if (!command && !event.altKey) {
      if (event.shiftKey && key === 'h') { hidden = !hidden; render(); event.preventDefault(); return; }
      const target = tools.find(item => item[2].toLowerCase() === key)?.[0];
      if (target || ['o', 'l'].includes(key)) {
        if (key === 'o') kind = 'ellipse';
        if (key === 'r') kind = 'rect';
        setTool(target || (key === 'l' ? 'line' : 'geo'));
        event.preventDefault();
        return;
      }
    }
    if (tool !== 'select' && !(command && ['z', 'y'].includes(key))) return;
    if (command && ['z', 'y'].includes(key)) {
      if (tool !== 'browse' && undo(key === 'y' || event.shiftKey)) event.preventDefault();
      return;
    }
    const all = ordered(), sel = all.filter(shape => selection.has(shape.id));
    if (!sel.length && !(command && key === 'v' && clipboard)) return;
    const step = event.shiftKey ? 10 : 1;
    const deltas = { arrowup: [0, -step], arrowdown: [0, step], arrowleft: [-step, 0], arrowright: [step, 0] };
    if (deltas[key] && !command) {
      const [x, y] = percent(deltas[key], view());
      apply(sel.map(shape => [shape.id, { ...shape, x: shape.x + x, y: shape.y + y }]));
    } else if (['delete', 'backspace'].includes(key)) {
      apply(sel.map(shape => [shape.id, null]));
      choose([]);
    } else if (command && key === 'c') clipboard = structuredClone(sel);
    else if (command && key === 'v') duplicate(clipboard || []);
    else if (command && key === 'd') duplicate(sel);
    else if (command && key === 'g') {
      const id = event.shiftKey ? null : crypto.randomUUID();
      apply(sel.map(shape => [shape.id, { ...shape, group_id: id }]));
    } else if (['[', ']'].includes(key)) {
      const forward = key === ']', edge = command && event.shiftKey;
      const others = all.filter(shape => !selection.has(shape.id));
      const first = all.indexOf(sel[0]), last = all.indexOf(sel.at(-1));
      const index = forward ? others.findIndex(shape => all.indexOf(shape) > last) :
        others.findLastIndex(shape => all.indexOf(shape) < first);
      const position = edge ? (forward ? others.length : 0) : index < 0 ? (forward ? others.length : 0) : index + Number(forward);
      let previous = others[position - 1]?.z_index;
      apply(sel.map(shape => {
        const z = fractionalIndex(previous, others[position]?.z_index);
        previous = z;
        return [shape.id, { ...shape, z_index: z }];
      }));
    } else return;
    event.preventDefault();
  }
  function endPass() {
    if (!pass) return;
    pass = false;
    layer.classList.remove('temporary-interact');
    preview.setMode('vector', true);
  }
  window.addEventListener('keydown', keys);
  window.addEventListener('keyup', event => { if (event.key === 'Alt') endPass(); });
  window.addEventListener('blur', endPass);
  function syncPhoneControls() {
    const simple = !!phone?.matches;
    layer.classList.toggle('simple-client-controls', simple);
    if (simple && tool !== 'browse') {
      finishInput();
      setTool('browse', true);
      preview.setMode('browse', true);
    }
    render();
  }
  phone?.addEventListener('change', syncPhoneControls);
  syncPhoneControls();
  async function refresh() {
    const nextRoute = routePath(getRoute());
    const serial = ++loading;
    if (nextRoute !== route && !changes.size) {
      if (route) history.set(route, { past: past.splice(0), future: future.splice(0) });
      const restored = history.get(nextRoute);
      if (restored) { past.push(...restored.past); future.push(...restored.future); }
      route = nextRoute;
      base = new Map();
      choose([]);
    }
    try {
      const rows = await load(nextRoute);
      if (serial !== loading || nextRoute !== route) return;
      const remote = new Map(rows.map(shape => [shape.id, shape]));
      for (const shape of rows) knownVersions.set(shape.id, Math.max(knownVersions.get(shape.id) ?? 0, shape.version));
      for (const [id, shape] of optimistic) {
        if ((remote.get(id)?.version ?? 0) >= shape.version || !shape.pending) optimistic.delete(id);
        else if (shape.route_path === route) {
          if (shape.deleted_at) remote.delete(id);
          else remote.set(id, shape);
        }
      }
      base = remote;
      render();
    } catch {}
  }
  function dropPending(frozen) {
    for (const op of frozen?.ops || []) {
      if (optimistic.get(op.id)?.version !== op.version + 1) continue;
      optimistic.delete(op.id);
      if (base.get(op.id)?.pending) base.delete(op.id);
      if (knownVersions.get(op.id) === op.version + 1) knownVersions.delete(op.id);
    }
  }
  async function reopen(frozen) {
    if (frozen.route_path !== routePath(getRoute())) throw Error('Open the original preview page to recover these drawings.');
    const rows = await load(frozen.route_path);
    route = frozen.route_path;
    loading++;
    dropPending(frozen);
    base = new Map(rows.map(shape => [shape.id, shape]));
    const copies = new Map();
    for (const { id, shape, version } of frozen.ops) {
      const current = base.get(id);
      if (shape && (current?.version ?? 0) !== version) copies.set(id, crypto.randomUUID());
    }
    for (const { id, shape, version } of frozen.ops) {
      const current = base.get(id);
      if (!shape) {
        if (current?.version === version) set(id, null);
        continue;
      }
      const props = { ...shape.props };
      for (const end of ['startBinding', 'endBinding']) {
        if (copies.has(props[end]?.id)) props[end] = { ...props[end], id: copies.get(props[end].id) };
      }
      const next = copies.get(id) || id;
      set(next, { ...shape, id: next, props });
    }
    setTool('select');
    choose([...changes.keys()]);
    return copies.size;
  }
  return {
    matchesRoute: path => path === routePath(getRoute()),
    begin: setTool, finish: finishInput, undo, refresh, render, reopen, dropPending, isDirty: () => !!changes.size || !!edit?.element.value.trim(),
    usesTools: () => !stopped && !phone?.matches,
    tool: () => tool,
    draft() {
      return { route, tool, changes: [...changes], versions: [...versions],
        ...(edit ? { inline: { shape: edit.shape, text: edit.element.value, fresh: edit.fresh, auto: edit.auto } } : {}) };
    },
    restore(value) {
      if (!value || !Array.isArray(value.changes)) return;
      route = value.route || routePath(getRoute());
      changes = new Map(value.changes);
      versions = new Map(value.versions);
      setTool(value.tool === 'browse' ? 'select' : value.tool || 'select');
      if (value.inline) {
        editText({ ...value.inline.shape, props: { ...value.inline.shape.props, text: value.inline.text } }, value.inline.fresh, value.inline.auto);
      }
    },
    wipe() { finishInput(); changes.clear(); versions.clear(); past.length = future.length = 0; choose([]); changed(); },
    freeze() {
      const v = view(), visible = canvasShapes();
      const pinMap = pins(v);
      const marks = [...changes.values()].filter(Boolean)
        .map(shape => markGeometry(shape, v, visible, id => pinMap[id])).filter(Boolean);
      return { route_path: route || routePath(getRoute()), shapes: [...visible.values()], view: v, pins: pinMap, marks,
        matchesView: !route || route === routePath(getRoute()),
        ops: [...changes].map(([id, shape]) => ({ id, version: versions.get(id),
          type: shape ? (versions.get(id) ? 'shape:patch' : 'shape:upsert') : 'shape:delete', ...(shape ? { shape } : {}) })) };
    },
    accepted(frozen, pending = true) {
      for (const op of frozen.ops) {
        const shape = op.shape || base.get(op.id) || { route_path: frozen.route_path };
        const version = op.version + 1;
        knownVersions.set(op.id, Math.max(knownVersions.get(op.id) ?? 0, version));
        if (pending) {
          const next = { ...shape, id: op.id, version, pending: true, deleted_at: op.type === 'shape:delete' ? 1 : null };
          optimistic.set(op.id, next);
          if (frozen.route_path === route) {
            if (next.deleted_at) base.delete(op.id);
            else base.set(op.id, next);
          }
        } else if (optimistic.get(op.id)?.version === version) optimistic.delete(op.id);
      }
      if (pending) { changes.clear(); versions.clear(); choose([]); }
    },
    browse() { setTool('browse', true); },
    legacy() { if (tool !== 'browse') setTool('browse', true); },
    receive(message) { trail(message.actorId, message.route_path, message.point); },
    stop() {
      stopped = true;
      document.removeEventListener('pointerdown', dismissOutside);
      window.removeEventListener('resize', fitOpenPopover);
      window.visualViewport?.removeEventListener('resize', fitOpenPopover);
      phone?.removeEventListener('change', syncPhoneControls);
      window.removeEventListener('keydown', keys);
      layer.hidden = true;
      dock.hidden = true;
    }
  };
}
