// @ts-check
import { cloudSnapshot, prepareSnapshot } from './local-snapshots.js';
import { encodeSnapshot } from './snapshot-encoding.js';

export function createCloud({ url, room, managed, request, root, source, guardViewChange, notes, save, notify, cloudConsent }) {
  const get = name => document.getElementById('cloud-' + name);
  const panel = document.getElementById('cloud');
  const frame = /** @type {HTMLIFrameElement} */ (document.getElementById('preview'));
  const rawLogs = /** @type {HTMLInputElement} */ (document.getElementById('cloud-raw'));
  const zoomControl = /** @type {HTMLSelectElement} */ (document.getElementById('cloud-zoom'));
  const controls = panel.querySelectorAll('#cloud-pin, #cloud-zoom, #cloud-diagnostics');
  const page = get('page'), toggle = get('toggle'), form = get('form');
  const input = /** @type {HTMLInputElement} */ (document.getElementById('cloud-note'));
  const viewportSize = /** @type {HTMLSelectElement} */ (document.getElementById('viewport-size'));
  const parsed = new URL(url);
  const route = parsed.pathname + parsed.search + parsed.hash;
  const lifetime = new AbortController();
  const listen = (node, event, fn) => node.addEventListener(event, fn, { signal: lifetime.signal });
  let revision = 0, timer, active, data, image, selection, pending, saving = false;
  let mode = true;
  const markers = new Map();

  async function post(path, options) {
    if (!cloudConsent.allowed(room)) throw Error('Cloud Render has not been allowed for this review.');
    const response = await request(root + '/api/capture' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SiteNote-Cloud-Consent': '1' },
      body: JSON.stringify({ url, ...options }),
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(path ? 5000 : 50000)])
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.message || 'Cloud Render is unavailable.');
    return result;
  }

  function logs() {
    const level = data.errorTriage?.signalLevel || 'unknown';
    get('signal').textContent = level;
    const raw = rawLogs.checked;
    const lines = [...(data.consoleErrors || []), ...(data.failedRequests || []).map(r => r.status + ' ' + r.url)];
    get('logs').querySelector('pre').textContent = !raw && ['clean', 'third_party_noise'].includes(level)
      ? 'No actionable errors reported.' : lines.join('\n') || 'No logs recorded.';
  }

  function zoom() {
    const scale = Number(zoomControl.value);
    page.style.width = scale ? data.pageSize.width * scale + 'px' : '100%';
  }

  function pinMode(on) {
    mode = on;
    get('pin').setAttribute('aria-pressed', String(mode));
    page.classList.toggle('pinning', on);
  }

  function place(node, point) {
    node.style.left = point[0] + '%';
    node.style.top = point[1] + '%';
  }

  function pins() {
    for (const marker of markers.values()) marker.remove();
    markers.clear();
    if (!data || panel.hidden) return;
    const targets = new Map((data.elements || []).filter(e => e?.box).map(e => [e.selector, e.box]));
    for (const note of notes()) {
      const pin = note.livePin || note.pin;
      if (!pin?.element || pin.route !== route) continue;
      const marker = document.createElement('button');
      marker.className = 'cloud-marker';
      marker.title = note.text;
      marker.setAttribute('aria-label', note.text);
      marker.textContent = String(markers.size + 1);
      marker.onclick = () => notify(note.text);
      const box = targets.get(pin.element.selector);
      if (!box) continue;
      const { width, height } = data.pageSize;
      const [x, y] = [pin.point[0] * width / 100, pin.point[1] * height / 100];
      const inside = x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;
      place(marker, inside ? pin.point : [100 * (box.x + box.width / 2) / width, 100 * (box.y + box.height / 2) / height]);
      markers.set(note.id, marker);
      page.append(marker);
    }
  }

  function locate(id) {
    const marker = markers.get(id);
    if (!marker) return false;
    marker.scrollIntoView({ block: 'center', inline: 'center' });
    marker.focus();
    return true;
  }

  function cancel() {
    selection?.node.classList.remove('selected');
    selection = pending = undefined;
    form.hidden = true;
    input.value = '';
  }

  function overlay(elements) {
    const { width, height } = data.pageSize;
    const area = e => e.box.width * e.box.height;
    const valid = elements.filter(e => e?.selector && e.box &&
      [e.box.x, e.box.y, e.box.width, e.box.height].every(Number.isFinite) &&
      e.box.width > 0 && e.box.height > 0);
    // Smaller nested targets should receive the click over their containers.
    for (const item of valid.sort((a, b) => area(b) - area(a))) {
      const { selector, tag = '', name = '', role = '', box } = item;
      const node = document.createElement('button');
      node.className = 'cloud-box';
      const label = tag + ' · ' + selector;
      node.setAttribute('aria-label', 'Pin ' + (name || label));
      const badge = document.createElement('span');
      badge.textContent = label;
      node.append(badge);
      place(node, [100 * box.x / width, 100 * box.y / height]);
      node.style.width = 100 * box.width / width + '%';
      node.style.height = 100 * box.height / height + '%';
      if (box.x > width / 2) badge.style.right = '0';
      if (box.y > height / 2) {
        badge.style.top = 'auto';
        badge.style.bottom = '100%';
      }
      node.onclick = event => {
        if (saving) return;
        selection?.node.classList.remove('selected');
        node.classList.add('selected');
        const rect = page.getBoundingClientRect();
        const point = event.detail ? [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height]
          : [(box.x + box.width / 2) / width, (box.y + box.height / 2) / height];
        selection = { node, point: point.map(v => Math.max(0, Math.min(100, v * 100))), element: { selector, tag, name, role } };
        pending = undefined;
        get('target').textContent = label;
        form.hidden = false;
        input.focus({ preventScroll: true });
      };
      page.append(node);
    }
    if (!valid.length) get('status').textContent = 'No pinnable elements found in this capture.';
  }

  async function submit(event) {
    event.preventDefault();
    if (saving || !selection || !input.value.trim()) return;
    saving = true;
    input.readOnly = true;
    get('status').textContent = 'Saving pin…';
    try {
      if (!pending) {
        const { width, height } = data.pageSize;
        const scale = Math.min(1, 10000 / Math.max(width, height));
        const viewport = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
        const { point, element } = selection;
        const encoded = await encodeSnapshot(image, { x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight },
          managed ? 'live' : 'live-legacy');
        const snapshot = await prepareSnapshot(encoded, managed, false);
        if (lifetime.signal.aborted) return;
        pending = { text: input.value.trim(), operationId: crypto.randomUUID(), viewport, strokes: [],
          pin: { point, element, route, viewport }, snapshot };
      }
      await save(pending);
      cancel();
      get('status').textContent = '';
      notify('Pin saved.');
    } catch (error) {
      get('status').textContent = error.message;
    } finally {
      saving = false;
      input.readOnly = false;
    }
  }

  function change(show) {
    clearTimeout(timer);
    revision++;
    cancel();
    panel.hidden = !show;
    toggle.setAttribute('aria-pressed', String(show));
    document.body.classList.toggle('cloud-active', show);
    source(!show);
    data = image = undefined;
    page.replaceChildren();
    pins();
  }

  async function render(fresh = false, remember = false) {
    active = false;
    change(true);
    const current = revision;
    const mobile = viewportSize.value === 'mobile';
    const width = mobile ? 390 : 1280, height = mobile ? 844 : 720;
    const cache = value => cloudSnapshot(room, url, width, height, value).catch(() => undefined);
    get('warning').hidden = get('logs').hidden = true;
    get('diagnostics').setAttribute('aria-expanded', 'false');
    controls.forEach(control => control.toggleAttribute('disabled', true));
    rawLogs.checked = false;
    get('signal').textContent = '';
    get('status').textContent = 'Rendering page…';
    if (remember) void post('/mode', { remember: true }).catch(() => notify('Could not remember Cloud Render for this site.'));
    try {
      const cached = !fresh && await cache();
      if (revision !== current) return;
      const result = cached || await post('', { width, height, noCache: fresh });
      if (revision !== current) return;
      const img = new Image();
      img.alt = result.title || 'Full-page capture';
      const raw = result.screenshotBase64.replace(/^data:image\/(png|jpeg|webp);base64,/, '');
      img.src = 'data:image/' + (raw.startsWith('/9j') ? 'jpeg' : raw.startsWith('UklG') ? 'webp' : 'png') + ';base64,' + raw;
      await img.decode();
      if (revision !== current) return;
      data = result;
      image = img;
      page.style.aspectRatio = data.pageSize.width + '/' + data.pageSize.height;
      page.replaceChildren(img);
      get('status').textContent = '';
      get('warning').hidden = data.quality?.usable !== false;
      get('warning').querySelector('span').textContent = 'Check capture · ' + (data.quality?.pageState || 'unknown');
      zoom();
      logs();
      overlay(data.elements || []);
      pins();
      controls.forEach(control => control.toggleAttribute('disabled', false));
      if (!cached) void cache(result);
    } catch (error) {
      if (revision === current) get('status').textContent = error.message + ' Try Refresh or switch off Cloud Render.';
    }
  }

  function fallback() {
    if (!active || !panel.hidden || lifetime.signal.aborted) return;
    clearTimeout(timer);
    guardViewChange(() => {
      if (active && !lifetime.signal.aborted) void render(false, true);
    });
  }
  function direct(auto) {
    change(false);
    active = auto;
    if (auto) timer = setTimeout(fallback, 12000);
  }
  listen(document.getElementById('refresh'), 'click', () => {
    if (!active || !panel.hidden) return;
    clearTimeout(timer);
    timer = setTimeout(fallback, 12000);
  });
  listen(frame, 'error', () => { if (active) fallback(); });
  listen(frame, 'load', () => {
    if (!active || !panel.hidden) return;
    clearTimeout(timer);
    // Some frame-busters navigate to a blank document. Never read cross-origin DOM.
    try { if (frame.contentWindow.location.href === 'about:blank') fallback(); } catch {}
  });
  listen(window, 'message', event => {
    if (active && event.source === frame.contentWindow && event.origin === parsed.origin &&
        event.data?.type === 'sitenote:frame-blocked') fallback();
  });
  listen(toggle, 'click', () => {
    if (!saving && form.hidden) guardViewChange(() => {
      if (lifetime.signal.aborted) return;
      if (!panel.hidden) return direct(false);
      void Promise.resolve(cloudConsent.run(room, () => render(false, true), undefined, {
        reconsider: true, valid: () => !lifetime.signal.aborted
      })).catch(error => notify(error.message));
    });
    else notify('Finish or cancel your pin first.');
  });
  listen(get('diagnostics'), 'click', () => {
    get('logs').hidden = !get('logs').hidden;
    get('diagnostics').setAttribute('aria-expanded', String(!get('logs').hidden));
  });
  listen(get('raw'), 'change', logs);
  listen(get('zoom'), 'change', zoom);
  listen(get('pin'), 'click', () => pinMode(!mode));
  for (const id of ['retry', 'refresh']) listen(get(id), 'click', () => {
    if (form.hidden) void render(true);
    else notify('Finish or cancel your pin first.');
  });
  listen(form, 'submit', submit);
  listen(input, 'input', () => { pending = undefined; });
  listen(get('cancel'), 'click', () => { if (!saving) cancel(); });
  toggle.hidden = false;
  pinMode(true);
  if (!cloudConsent.allowed(room)) direct(false);
  else post('/mode', {}).catch(() => ({ mode: 'iframe' })).then(result => {
    if (!revision) result.mode === 'cloud_browser' ? render() : direct(true);
  });
  return { pins, locate, stop() {
    lifetime.abort();
    revision++;
    clearTimeout(timer);
    toggle.hidden = panel.hidden = true;
    toggle.setAttribute('aria-pressed', 'false');
    get('logs').querySelector('pre').textContent = '';
    get('target').textContent = '';
    document.body.classList.remove('cloud-active');
    cancel();
    page.replaceChildren();
  } };
}
