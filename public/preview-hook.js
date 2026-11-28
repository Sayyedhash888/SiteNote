(() => {
  const prefix = /^\/preview\/[\w-]+/.exec(location.pathname)?.[0];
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
  if (parentWindow === window) return;
  if (document.documentElement.hasAttribute('data-preview-error')) {
    parentWindow.postMessage({ type: 'scopeshield:upstream-error' }, location.origin);
    return;
  }
  const anchors = new Map();
  let notebookOrigin;

  window.addEventListener('message', event => {
    if (event.source !== parentWindow || !event.data) return;
    if (notebookOrigin && event.origin !== notebookOrigin) return;
    if (event.data.type === 'scopeshield:remove-anchor') { anchors.delete(event.data.id); return; }
    if (event.data.type !== 'scopeshield:anchor') return;
    notebookOrigin = event.origin;
    const { id, x, y } = event.data;
    if (typeof id !== 'string' || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const target = document.elementFromPoint(x * window.innerWidth, y * window.innerHeight);
    if (!target) return;
    const rect = target.getBoundingClientRect();
    anchors.set(id, { target, left: rect.left, top: rect.top });
    parentWindow.postMessage({ type: 'scopeshield:anchor-ready', id }, notebookOrigin);
  });

  function updateAnchors() {
    if (notebookOrigin && anchors.size) {
      const changes = [];
      for (const [id, anchor] of anchors) {
        if (!anchor.target.isConnected) {
          changes.push({ id, missing: true });
          anchors.delete(id);
          continue;
        }
        const rect = anchor.target.getBoundingClientRect();
        const x = (rect.left - anchor.left) / window.innerWidth;
        const y = (rect.top - anchor.top) / window.innerHeight;
        if (x !== anchor.x || y !== anchor.y) {
          anchor.x = x;
          anchor.y = y;
          changes.push({ id, x, y });
        }
      }
      if (changes.length) parentWindow.postMessage({ type: 'scopeshield:anchor-move', changes }, notebookOrigin);
    }
    requestAnimationFrame(updateAnchors);
  }
  requestAnimationFrame(updateAnchors);
})();
