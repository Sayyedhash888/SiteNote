import { captureDomContext } from './dom-context';

export function projectAnchor(witness, rect, width, height) {
  const pixels = [rect.left + rect.width * witness.offset[0] / 100, rect.top + rect.height * witness.offset[1] / 100];
  return {
    pixels,
    point: [pixels[0] / width * 100, pixels[1] / height * 100],
    scale: [rect.width / witness.size[0] * witness.viewport.width / width,
      rect.height / witness.size[1] * witness.viewport.height / height]
  };
}

if (typeof window !== 'undefined') (() => {
  const prefix = /^\/preview\/[\w-]+/.exec(location.pathname)?.[0];
  const script = document.currentScript;
  const original = script?.src && new URL(script.src).searchParams.get('anchor');
  const proxyOrigin = location.origin;
  if (prefix) {
    // Sandboxed documents can use temporary preferences without accessing notebook storage.
    for (const name of ['localStorage', 'sessionStorage']) {
      try {
        void window[name];
      } catch {
        const values = new Map();
        const storage = {
          get length() { return values.size; },
          key(index) { return Array.from(values.keys())[index] ?? null; },
          getItem(key) { return values.get(String(key)) ?? null; },
          setItem(key, value) { values.set(String(key), String(value)); },
          removeItem(key) { values.delete(String(key)); },
          clear() { values.clear(); }
        };
        Object.defineProperty(window, name, { value: storage, configurable: true });
      }
    }
    function rebase(value) {
      return typeof value === 'string' && /^\/(?![\/\\])/.test(value) && !value.startsWith(prefix + '/')
        ? location.origin + prefix + value : value;
    }
    function rebaseSrcset(value) {
      return typeof value === 'string'
        ? value.replace(/(^|,\s*)(\/(?!\/)[^\s,]+)/g, (_, start, url) => start + rebase(url))
        : value;
    }
    function rebaseMediaAttribute(name, value) {
      return name === 'srcset' ? rebaseSrcset(value) : rebase(value);
    }
    // Gallery code can assign root-relative media after the initial HTML has loaded.
    for (const [prototype, attributes] of [
      [HTMLImageElement.prototype, ['src', 'srcset']],
      [HTMLSourceElement.prototype, ['src', 'srcset']],
      [HTMLMediaElement.prototype, ['src']],
      [HTMLVideoElement.prototype, ['poster']]
    ]) {
      for (const name of attributes) {
        const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
        Object.defineProperty(prototype, name, {
          ...descriptor,
          set(value) { descriptor.set.call(this, rebaseMediaAttribute(name, value)); }
        });
      }
    }
    const setAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) {
      const attribute = String(name).toLowerCase();
      if (/^(IMG|SOURCE|VIDEO|AUDIO)$/.test(this.tagName) && /^(src|srcset|poster)$/.test(attribute)) {
        value = rebaseMediaAttribute(attribute, value);
      }
      return setAttribute.call(this, name, value);
    };
    function rebaseMediaMarkup(markup) {
      if (typeof markup !== 'string') return markup;
      return markup.replace(/<(?:img|source|video|audio)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi, tag =>
        tag.replace(/\s(?:(src|srcset|poster)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))|[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))/gi,
          (attribute, name, raw, double, single, bare) => {
            if (!name) return attribute;
            const value = rebaseMediaAttribute(name.toLowerCase(), double ?? single ?? bare);
            const quote = double !== undefined ? '"' : single !== undefined ? "'" : '';
            return attribute.slice(0, -raw.length) + quote + value + quote;
          }));
    }
    const innerHTML = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    Object.defineProperty(Element.prototype, 'innerHTML', {
      ...innerHTML,
      set(markup) { innerHTML.set.call(this, rebaseMediaMarkup(markup)); }
    });
    const insertAdjacentHTML = Element.prototype.insertAdjacentHTML;
    Element.prototype.insertAdjacentHTML = function (position, markup) {
      return insertAdjacentHTML.call(this, position, rebaseMediaMarkup(markup));
    };
    const fetchPage = window.fetch;
    window.fetch = function (input, options) {
      return fetchPage.call(this, rebase(input), options);
    };
    const openRequest = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...options) {
      return openRequest.call(this, method, rebase(url), ...options);
    };
  }

  const parentWindow = window.parent;
  if (document.documentElement.hasAttribute('data-preview-error')) {
    parentWindow.postMessage({ type: 'scopeshield:upstream-error' }, proxyOrigin);
    return;
  }
  const anchors = new Map();
  let notebookOrigin;
  let liveChecks, liveResult, lastCheck = 0;
  let pageWatch, reportedPage, pendingFocus, watchScroll, snapshotModule;

  function loadSnapshot() {
    return snapshotModule ??= import(proxyOrigin + prefix + '/__sitenote/dom-snapshot.js').catch(error => {
      snapshotModule = undefined;
      throw error;
    });
  }

  const rounded = value => Math.round(value * 100) / 100;

  function currentPage() {
    if (!prefix || !location.pathname.startsWith(prefix + '/')) return '';
    const route = /^#!?\//.test(location.hash) ? location.hash.split('?')[0] : '';
    return location.pathname.slice(prefix.length) + route;
  }

  function fingerprint(parts) {
    let hash = 2166136261;
    for (const char of JSON.stringify(parts)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function targetKey(target) {
    const pathname = prefix && /^(?:[\w-]{24,32}|[\w-]{56})$/.test(original ?? '') && location.pathname.startsWith(prefix + '/')
      ? '/preview/' + original + location.pathname.slice(prefix.length) : location.pathname;
    const parts = [pathname];
    for (let node = target; node; node = node.parentElement) {
      parts.push(node.localName, node.id, node.getAttribute('role'));
    }
    return fingerprint(parts);
  }

  function targetContext(target) {
    const parts = [];
    // Widgets can replace their content without changing the URL or the DOM path.
    for (let node = target; node && node !== document.body; node = node.parentElement) {
      const labels = [node.id, node.getAttribute('aria-label'), node.getAttribute('data-sitenote-anchor'),
        node.getAttribute('alt')];
      for (const child of Array.from(node.childNodes).slice(0, 32)) {
        if (child.nodeType === Node.TEXT_NODE || (child.nodeType === Node.ELEMENT_NODE &&
            (child.matches('figcaption, legend, h1, h2, h3, h4, h5, h6, title') ||
              (!child.firstElementChild && !child.matches('script, style, template, noscript'))))) {
          labels.push(child.textContent?.trim());
        }
      }
      const names = labels.filter(Boolean).map(label => label.replace(/\s+/g, ' ').slice(0, 160));
      if (names.length) parts.push(names);
    }
    if (parts.length) return fingerprint(parts);
    // Empty space can hit a container whose heading is nested inside it.
    const heading = target.querySelector('h1')?.textContent.trim().replace(/\s+/g, ' ').slice(0, 160);
    if (heading) return fingerprint([document.title, heading]);
  }

  function isVisibleAt(target, x, y) {
    const hit = document.elementFromPoint(x, y);
    if (!hit || !target.contains(hit)) return false;
    for (let node = target; node; node = node.parentElement) {
      if (getComputedStyle(node).opacity === '0') return false;
    }
    return true;
  }

  function targetWitness(target, geometry) {
    const path = [];
    for (let node = target; node.parentElement; node = node.parentElement) {
      path.unshift(Array.prototype.indexOf.call(node.parentElement.children, node));
    }
    if (path.length > 32) return;
    const dom_context = captureDomContext(target);
    return {
      path, key: targetKey(target), context: targetContext(target), page: currentPage(),
      ...(dom_context ? { dom_context } : {}),
      ...geometry
    };
  }

  function findTarget({ path, key, page, context }) {
    if (!context) return;
    if (page && page !== currentPage()) return;
    let target = document.documentElement;
    for (const index of path) target = target?.children[index];
    if (target && targetKey(target) === key && targetContext(target) === context) return target;
  }

  function findNotebookTarget(witness) {
    const legacy = findTarget(witness);
    if (legacy || !witness.notebookPin) return legacy && { target: legacy, match_state: 'exact', confidence: 1 };
    if (witness.page && witness.page !== currentPage()) return;
    const dom = witness.dom_context;
    if (!dom?.tag || !/^[a-z][a-z0-9-]*$/.test(dom.tag)) return;
    const normalize = value => (value || '').normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ').slice(0, 200);
    const text = normalize(dom.text);
    const aria = normalize(dom.attributes?.['aria-label']);
    const pairs = new Map();
    for (let i = 1; i < text.length; i++) {
      const pair = text.slice(i - 1, i + 1);
      pairs.set(pair, (pairs.get(pair) || 0) + 1);
    }
    function similarity(target) {
      const other = normalize(target.innerText);
      if (text === other) return text ? 1 : 0;
      if (text.length < 2 || other.length < 2) return 0;
      const remaining = new Map(pairs);
      let matches = 0;
      for (let i = 1; i < other.length; i++) {
        const pair = other.slice(i - 1, i + 1);
        if (remaining.get(pair) > 0) { matches++; remaining.set(pair, remaining.get(pair) - 1); }
      }
      return 2 * matches / (text.length + other.length - 2);
    }
    for (const attribute of ['id', 'data-testid', 'data-test', 'data-sitenote-anchor', 'selector']) {
      const value = attribute === 'selector' ? dom.selector : dom.attributes?.[attribute];
      if (!value) continue;
      let target;
      try { target = document.querySelector(attribute === 'selector' ? value : '[' + attribute + '="' + CSS.escape(value) + '"]'); }
      catch { continue; }
      if (target?.localName === dom.tag && (text ? similarity(target) >= .85 :
          attribute !== 'selector' || (!!aria && normalize(target.getAttribute('aria-label')) === aria))) {
        return { target, match_state: 'exact', confidence: 1 };
      }
    }
    if (!text && !aria) return;
    let best;
    for (const target of Array.from(document.getElementsByTagName(dom.tag)).slice(0, 800)) {
      const rect = target.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const score = aria && normalize(target.getAttribute('aria-label')) === aria ? 1 : similarity(target);
      if (score < .7) continue;
      const distance = Math.hypot(rect.left - dom.bounding_box.x, rect.top - dom.bounding_box.y);
      if (!best || score > best.score || (score === best.score && distance < best.distance)) best = { target, score, distance };
    }
    if (best) return { target: best.target, match_state: 'reanchored', confidence: .75 + .19 * best.score };
  }

  function resolveLiveTarget(witness) {
    const located = findNotebookTarget(witness);
    if (!located) return;
    const { target, ...match } = located;
    const { id, offset } = witness;
    const rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = rect.left + rect.width * offset[0] / 100;
    const y = rect.top + rect.height * offset[1] / 100;
    if (!isVisibleAt(target, x, y)) {
      const [left, right] = [Math.max(0, rect.left), Math.min(innerWidth, rect.right)];
      const [top, bottom] = [Math.max(0, rect.top), Math.min(innerHeight, rect.bottom)];
      if (right <= left || bottom <= top || ![.25, .5, .75].some(position =>
        isVisibleAt(target, (left + right) / 2, top + (bottom - top) * position))) return;
    }
    return { id, point: [x / innerWidth * 100, y / innerHeight * 100].map(rounded),
      size: [rect.width, rect.height].map(rounded), ...match };
  }

  function validTarget(target) {
    return typeof target?.id === 'string' && typeof target.key === 'string' &&
      Array.isArray(target.path) && target.path.length <= 32 && target.path.every(index => Number.isSafeInteger(index) && index >= 0) &&
      Array.isArray(target.offset) && target.offset.length === 2 &&
      target.offset.every(value => Number.isFinite(value) && value >= 0 && value <= 100);
  }

  if (parentWindow === window) {
    window.siteNoteLocateEvidence = witness => {
      const target = findNotebookTarget(witness)?.target;
      if (!target) return false;
      target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      return !!resolveLiveTarget(witness);
    };
    return;
  }

  window.addEventListener('message', event => {
    if (event.source !== parentWindow || event.origin !== proxyOrigin || !event.data) return;
    if (notebookOrigin && event.origin !== notebookOrigin) return;
    if (event.data.type === 'scopeshield:snapshot') {
      if (typeof event.data.id !== 'string') return;
      const { id, point } = event.data;
      const kind = event.data.kind === 'context' ? 'context' : 'legacy';
      loadSnapshot()
        .then(module => module.viewportSnapshot(undefined, { preserveScroll: watchScroll && event.data.preserve === true,
          kind, point: kind === 'context' && Array.isArray(point) && point.length === 2 &&
            point.every(n => Number.isFinite(n) && n >= 0 && n <= 100) ? point : undefined }))
        .catch(() => null)
        .then(image => parentWindow.postMessage({ type: 'scopeshield:snapshot-result', id, image }, event.origin));
      return;
    }
    if (event.data.type === 'scopeshield:scroll-now') { if (watchScroll) reportScroll(); return; }
    if (event.data.type === 'scopeshield:clear-selection') {
      window.getSelection()?.removeAllRanges();
      return;
    }
    if (event.data.type === 'scopeshield:watch-page') {
      notebookOrigin = event.origin;
      pageWatch = event.data.generation;
      watchScroll = event.data.watchScroll === true;
      if (watchScroll) void loadSnapshot().catch(() => {});
      reportedPage = undefined;
      if (watchScroll) reportScroll();
      return;
    }
    if (event.data.type === 'scopeshield:focus-target' || event.data.type === 'scopeshield:focus-route') {
      const { target } = event.data;
      if (!validTarget(target)) return;
      if (event.data.type === 'scopeshield:focus-route') {
        const [pathname, fragment = ''] = target.page.split('#', 2);
        if (pathname !== currentPage().split('#')[0]) return;
        location.hash = fragment;
      }
      pendingFocus = { target, until: performance.now() + 4000 };
      return;
    }
    if (event.data.type === 'scopeshield:restore-anchor') {
      const { target } = event.data;
      if (!validTarget(target) || !Array.isArray(target.point) || target.point.length !== 2 || !target.point.every(Number.isFinite) ||
          !Array.isArray(target.size) || target.size.length !== 2 || !target.size.every(value => Number.isFinite(value) && value > 0) ||
          !target.viewport?.width || !target.viewport?.height) return;
      anchors.set(target.id, { witness: target, geometry: target, checkVisibility: true });
      return;
    }
    if (event.data.type === 'scopeshield:check-live') {
      const { sequence, targets } = event.data;
      if (!Number.isSafeInteger(sequence) || !Array.isArray(targets)) return;
      notebookOrigin = event.origin;
      liveChecks = { sequence, targets: targets.slice(0, 136).filter(validTarget) };
      liveResult = undefined;
      lastCheck = 0;
      return;
    }
    if (event.data.type === 'scopeshield:remove-anchor') { anchors.delete(event.data.id); return; }
    if (event.data.type !== 'scopeshield:anchor') return;
    notebookOrigin = event.origin;
    const { id, x, y, checkVisibility, bounds } = event.data;
    if (typeof id !== 'string' || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const px = x * window.innerWidth;
    const py = y * window.innerHeight;
    let target = document.elementFromPoint(px, py);
    if (!target) return;
    let rect = target.getBoundingClientRect();
    if (Number.isFinite(bounds?.width) && Number.isFinite(bounds?.height)) {
      const minWidth = bounds.width * innerWidth * .0062, minHeight = bounds.height * innerHeight * .0062;
      for (let parent = target; parent && parent !== document.body; parent = parent.parentElement) {
        const candidate = parent.getBoundingClientRect();
        if (candidate.width < minWidth || candidate.height < minHeight) continue;
        target = parent;
        rect = candidate;
        break;
      }
    }
    const size = [rect.width, rect.height].map(rounded);
    if (!size.every(value => value > 0)) return;
    const geometry = {
      point: [x * 100, y * 100].map(rounded),
      offset: [(px - rect.left) / rect.width * 100, (py - rect.top) / rect.height * 100].map(rounded),
      size, viewport: { width: innerWidth, height: innerHeight }
    };
    const witness = targetWitness(target, geometry);
    anchors.set(id, { target, geometry, witness, checkVisibility: checkVisibility === true });
    parentWindow.postMessage({ type: 'scopeshield:anchor-ready', id, visible: isVisibleAt(target, px, py),
      witness }, notebookOrigin);
  });

  let scrollFrame;
  function reportScroll() {
    if (!notebookOrigin || pageWatch === undefined) return;
    parentWindow.postMessage({ type: 'sitenote:scroll', generation: pageWatch,
      scrollX: window.scrollX, scrollY: window.scrollY,
      docWidth: document.documentElement.scrollWidth, docHeight: document.documentElement.scrollHeight,
      viewportWidth: innerWidth, viewportHeight: innerHeight }, notebookOrigin);
  }
  function scheduleScroll() {
    if (!watchScroll || scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => { scrollFrame = undefined; reportScroll(); });
  }
  window.addEventListener('scroll', () => {
    if (liveChecks?.targets.length) lastCheck = 0;
    scheduleScroll();
  }, { capture: true, passive: true });
  window.addEventListener('resize', scheduleScroll, { passive: true });
  window.addEventListener('pointerdown', () => { if (watchScroll) reportScroll(); }, { capture: true, passive: true });
  new ResizeObserver(scheduleScroll).observe(document.documentElement);

  function updateAnchors(now) {
    const check = now - lastCheck >= 65;
    if (check) lastCheck = now;
    const page = currentPage();
    if (notebookOrigin && pageWatch !== undefined && page !== reportedPage) {
      reportedPage = page;
      parentWindow.postMessage({ type: 'scopeshield:preview-page', page, generation: pageWatch }, notebookOrigin);
    }
    if (check && pendingFocus) {
      const { target: witness, until } = pendingFocus;
      const target = findNotebookTarget(witness)?.target;
      if (target?.getClientRects().length && pendingFocus.scrolled !== target) {
        pendingFocus.scrolled = target;
        target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        const rect = target.getBoundingClientRect();
        const x = rect.left + rect.width * witness.offset[0] / 100;
        const y = rect.top + rect.height * witness.offset[1] / 100;
        if (x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) {
          window.scrollBy({ left: x - innerWidth / 2, top: y - innerHeight / 2, behavior: 'instant' });
        }
      }
      const found = target && !!resolveLiveTarget(witness);
      if (found || now >= until) {
        pendingFocus = undefined;
        parentWindow.postMessage({ type: 'scopeshield:focus-result', id: witness.id, found: !!found }, notebookOrigin);
      }
    }
    if (notebookOrigin && anchors.size && innerWidth && innerHeight) {
      const changes = [];
      for (const [id, anchor] of anchors) {
        const witness = anchor.witness;
        if (!anchor.target?.isConnected || (witness?.page && witness.page !== page) ||
            (check && witness?.context && targetContext(anchor.target) !== witness.context)) {
          anchor.target = check && witness ? findTarget(witness) : undefined;
        }
        if (!anchor.target) {
          if (!anchor.missing) changes.push({ id, missing: true });
          anchor.missing = true;
          if (!anchor.witness) anchors.delete(id);
          continue;
        }
        const rect = anchor.target.getBoundingClientRect();
        const { pixels, point, scale } = projectAnchor(anchor.geometry, rect, innerWidth, innerHeight);
        const x = (point[0] - anchor.geometry.point[0]) / 100;
        const y = (point[1] - anchor.geometry.point[1]) / 100;
        const size = [rect.width, rect.height].map(rounded);
        const viewport = { width: innerWidth, height: innerHeight };
        const moved = x !== anchor.x || y !== anchor.y || scale[0] !== anchor.scale?.[0] || scale[1] !== anchor.scale?.[1] ||
          viewport.width !== anchor.viewport?.width || viewport.height !== anchor.viewport?.height;
        const visible = (check || moved) && anchor.checkVisibility
          ? size.every(value => value > 0) && isVisibleAt(anchor.target, ...pixels) : anchor.visible;
        if (anchor.missing || moved || visible !== anchor.visible) {
          anchor.missing = false;
          anchor.x = x;
          anchor.y = y;
          anchor.scale = scale;
          anchor.viewport = viewport;
          anchor.visible = visible;
          changes.push({ id, x, y, visible, scale, point, size, viewport });
        }
      }
      if (changes.length) parentWindow.postMessage({ type: 'scopeshield:anchor-move', changes }, notebookOrigin);
    }
    if (check && liveChecks?.targets.length) {
      const matches = liveChecks.targets.map(resolveLiveTarget).filter(Boolean);
      const result = JSON.stringify(matches);
      if (result !== liveResult) {
        liveResult = result;
        parentWindow.postMessage({ type: 'scopeshield:live-check', sequence: liveChecks.sequence, matches }, notebookOrigin);
      }
    }
    requestAnimationFrame(updateAnchors);
  }
  requestAnimationFrame(updateAnchors);
  parentWindow.postMessage({ type: 'scopeshield:preview-ready' }, proxyOrigin);
})();
