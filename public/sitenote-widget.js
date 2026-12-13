import { downloadSnapshot, loadSnapshot, prepareSnapshot } from './local-snapshots';
import { viewportSnapshot } from './dom-snapshot';
import { captureDomContext } from './dom-context';
import { notebookEvidence } from './notebook-evidence.js';

const script = document.currentScript;
const review = script?.dataset.review;
const invite = new URLSearchParams(location.hash.slice(1));
const incoming = invite.get('sitenote');
if (script?.hasAttribute('data-preview-capture') && window.parent !== window) enablePreviewCapture(new URL(script.src).origin);
let key = incoming;
if (/^[a-f0-9]{32}$/.test(review ?? '')) {
  try {
    if (incoming && /^(?:[\w-]{24}|[\w-]{56})$/.test(incoming)) sessionStorage.setItem('sitenote.widget.' + review, incoming);
    else if (!incoming) key = sessionStorage.getItem('sitenote.widget.' + review);
  } catch {}
}
if (review && key && /^(?:[\w-]{24}|[\w-]{56})$/.test(key) && /^[a-f0-9]{32}$/.test(review)) {
  if (incoming) {
    const clean = new URL(location.href);
    clean.hash = invite.get('route') || '';
    history.replaceState(history.state, '', clean);
  }
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount, { once: true });
}

function enablePreviewCapture(notebookOrigin) {
  let capturing = false;
  let generation, nestedScroll = false;
  function reportView() {
    if (generation === undefined) return;
    const hash = /^#!?\//.test(location.hash) ? location.hash.split('?')[0] : '';
    window.parent.postMessage({ type: 'sitenote:preview-view', generation,
      page: location.pathname + hash, x: window.scrollX, y: window.scrollY, nestedScroll }, notebookOrigin);
  }
  window.addEventListener('scroll', event => {
    if (event.target !== document) nestedScroll = true;
    reportView();
  }, { capture: true, passive: true });
  window.addEventListener('hashchange', reportView);
  window.addEventListener('popstate', reportView);
  window.navigation?.addEventListener('currententrychange', reportView);
  window.addEventListener('message', async event => {
    if (event.source !== window.parent || event.origin !== notebookOrigin) return;
    const { type, id, kind, point } = event.data || {};
    if (type === 'sitenote:preview-capture-probe') {
      event.source.postMessage({ type: 'sitenote:preview-capture-ready', generation: event.data.generation }, notebookOrigin);
      if (Number.isSafeInteger(event.data.generation)) {
        generation = event.data.generation;
        reportView();
      }
      return;
    }
    if (type !== 'sitenote:preview-snapshot' || !/^[\da-f-]{36}$/.test(id || '') ||
        !['legacy', 'context'].includes(kind) ||
        (point !== undefined && (!Array.isArray(point) || point.length !== 2 ||
          !point.every(value => Number.isFinite(value) && value >= 0 && value <= 100)))) return;
    let image, error = capturing ? 'Widget capture already in progress.' : undefined;
    if (!capturing) {
      capturing = true;
      try { image = await viewportSnapshot(document.querySelector('[data-sitenote-widget]'), { kind, point }); }
      catch (cause) { error = cause.message || 'Widget capture failed.'; }
      finally { capturing = false; }
    }
    event.source.postMessage({ type: 'sitenote:preview-snapshot-result', id, image, error }, notebookOrigin);
  });
  // Hydrated and deferred integrations may start after the iframe load probe.
  // Announce availability only to the configured notebook; wait for its probe.
  window.parent.postMessage({ type: 'sitenote:preview-capture-available' }, notebookOrigin);
}

function mount() {
  const host = document.createElement('div');
  host.dataset.sitenoteWidget = '';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '<style>:host{position:fixed;z-index:2147483647;right:16px;bottom:16px;color:#111;font:15px system-ui}button,textarea{font:inherit}button{cursor:pointer;min-height:44px;border:1px solid #777;border-radius:6px;padding:6px 12px;background:white;color:#111}button:focus-visible,textarea:focus-visible{outline:2px solid #111;outline-offset:2px}button[type=submit],#toggle{background:#111;color:white}form{width:min(310px,calc(100vw - 64px));padding:14px;border:1px solid #777;border-radius:8px;background:white;box-shadow:0 4px 18px #0003;margin-bottom:8px}textarea{display:block;box-sizing:border-box;width:100%;margin:8px 0;padding:8px}p{margin:8px 0;max-width:310px}#status:not(:empty){background:white;padding:6px}#mark{position:fixed;pointer-events:none;border:3px solid white;outline:2px solid #111;box-sizing:border-box}</style>' +
    '<div id="mark" hidden></div><p id="status" role="status"></p><p id="sync" role="status"></p><button id="retry" hidden>Retry screenshots</button><button id="download" hidden>Download WebP</button><form hidden><label>Feedback<textarea required maxlength="500" rows="3"></textarea></label><p>SiteNote captures this view if your browser allows it.</p>' +
    '<button id="pick" type="button">Mark element</button> <button type="submit">Send note</button></form><button id="toggle" aria-expanded="false">SiteNote feedback</button>';
  document.body.append(host);
  const form = shadow.querySelector('form');
  const textarea = shadow.querySelector('textarea');
  const status = shadow.querySelector('#status');
  const toggle = shadow.querySelector('#toggle');
  const mark = shadow.querySelector('#mark');
  const send = shadow.querySelector('[type=submit]');
  const download = shadow.querySelector('#download');
  const lastSnapshot = 'sitenote.widget.snapshot.' + review;
  const endpoint = new URL('/api/widget/' + review + '/notes', script.src);
  const browserSession = crypto.randomUUID();
  let evidence;
  const notebook = fetch(endpoint, { credentials: 'omit', headers: { Authorization: 'Bearer ' + key },
    signal: AbortSignal.timeout(6000) }).then(response => response.ok ? response.json() : {})
    .then(({ notebook_id: id }) => {
      if (id) evidence = notebookEvidence({ notebookId: id, credential: key, origin: endpoint.origin, update() {},
        message: (text, retry) => { shadow.querySelector('#sync').textContent = text; shadow.querySelector('#retry').hidden = !retry; } });
      return id;
    }).catch(() => undefined);
  shadow.querySelector('#retry').onclick = () => evidence?.drain();
  function offerDownload(id) {
    download.hidden = !id;
    if (id) download.onclick = async () => {
      const blob = await loadSnapshot(id);
      if (blob) downloadSnapshot(blob, id);
      else download.hidden = true;
    };
  }
  try {
    const id = localStorage.getItem(lastSnapshot);
    if (id) loadSnapshot(id).then(blob => { if (blob && download.hidden) offerDownload(id); });
  } catch {}
  let target, picking = false, pending;
  const pct = (value, length) => Math.min(100, Math.max(0, Math.round(value / length * 10000) / 100));
  function bounds() {
    const rect = target?.isConnected && target.getBoundingClientRect();
    if (!rect || rect.right <= 0 || rect.bottom <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) return;
    return [Math.max(0, rect.left), Math.max(0, rect.top), Math.min(innerWidth, rect.right), Math.min(innerHeight, rect.bottom)];
  }
  function redraw() {
    const box = bounds();
    mark.hidden = !box;
    if (box) {
      const [left, top, right, bottom] = box;
      Object.assign(mark.style, { left: left + 'px', top: top + 'px', width: right - left + 'px', height: bottom - top + 'px' });
    }
  }
  toggle.onclick = () => {
    form.hidden = !form.hidden;
    toggle.setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) textarea.focus();
    else { target = null; picking = false; mark.hidden = true; }
  };
  shadow.querySelector('#pick').onclick = () => {
    picking = true;
    status.textContent = 'Click the element to mark it. Press Escape to cancel.';
  };
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && picking) {
      picking = false;
      status.textContent = '';
      shadow.querySelector('#pick').focus();
    }
  }, true);
  window.addEventListener('click', event => {
    if (!picking || event.composedPath().includes(host) || !(event.target instanceof Element)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    target = event.target;
    picking = false;
    status.textContent = 'Element marked.';
    redraw();
    textarea.focus({ preventScroll: true });
  }, true);
  window.addEventListener('scroll', redraw, { capture: true, passive: true });
  window.addEventListener('resize', redraw);
  form.onsubmit = async event => {
    event.preventDefault();
    const text = textarea.value.trim();
    if (!text || send.disabled) return;
    if (target && !bounds()) { status.textContent = 'Bring the marked element into view or mark it again.'; return; }
    const viewport = { width: innerWidth, height: innerHeight };
    const path = [];
    for (let node = target; node?.parentElement; node = node.parentElement) {
      path.unshift(Array.prototype.indexOf.call(node.parentElement.children, node));
    }
    const box = bounds();
    const points = box ? [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]], [box[0], box[1]]]
      .map(([x, y]) => [pct(x, viewport.width), pct(y, viewport.height)]) : undefined;
    const anchor = points && path.length <= 32 ? { path, page: location.pathname, tag: target.localName.toLowerCase(), elementId: target.id.slice(0, 120), dom_context: captureDomContext(target) } : undefined;
    const details = { text, viewport, strokes: points ? [{ size: 0.5, points }] : [], anchor };
    const signature = JSON.stringify(details);
    send.disabled = true;
    status.textContent = 'Saving note…';
    try {
      if (pending?.signature !== signature) {
        const managed = !!await notebook;
        let snapshot;
        const point = box ? [pct((box[0] + box[2]) / 2, viewport.width), pct((box[1] + box[3]) / 2, viewport.height)] : [50, 50];
        const pin = managed ? { point, route: location.pathname + location.search + location.hash,
          viewport: { ...viewport, dpr: devicePixelRatio || 1 }, scroll: { x: scrollX, y: scrollY, page: location.pathname } } : undefined;
        try {
          snapshot = await prepareSnapshot(await viewportSnapshot(host, { kind: managed ? 'context' : 'legacy', point }), managed);
          if (pin && snapshot.visual_patch) pin.visual_patch = snapshot.visual_patch;
        } catch { /* Share the note and its markup when capture is unavailable. */ }
        const { visual_patch, ...image } = snapshot || {};
        pending = { signature, body: { ...details, pin, snapshot: snapshot ? image : undefined, operationId: crypto.randomUUID() } };
      }
      const response = await fetch(endpoint, {
        method: 'POST', credentials: 'omit', signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key,
          ...(evidence ? { 'X-Review-Session': browserSession } : {}) },
        body: JSON.stringify(pending.body)
      });
      if (!response.ok) {
        if ([403, 410].includes(response.status)) {
          try { sessionStorage.removeItem('sitenote.widget.' + review); } catch {}
          throw Error('This link expired or does not match this site.');
        }
        throw Error('Could not save. Try again.');
      }
      const image = pending.body.snapshot;
      if (image) {
        offerDownload(image.id);
        if (evidence) {
          const { note } = await response.json();
          void evidence.queueCrop(note.id, image, pending.body.pin).catch(() => {});
        }
        try { localStorage.setItem(lastSnapshot, image.id); } catch {}
      }
      status.textContent = 'Note saved.';
      textarea.value = '';
      target = null;
      pending = null;
      redraw();
      toggle.click();
      toggle.focus();
    } catch (error) { status.textContent = error.message; }
    finally { send.disabled = false; }
  };
}
