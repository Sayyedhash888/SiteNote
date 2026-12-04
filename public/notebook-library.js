import { devKeyPattern, matchNotebook, normalizeProjectSlug, normalizeSource } from './notebook-normalize.mjs';
import { assetDigest, notebookMeta } from './local-snapshots.js';

const $ = id => document.getElementById(id);
const root = '/__sitenote_notebook';
const keyName = 'sitenote.dev_key';
const localPrefix = 'sitenote.local-notebook:';
const readKey = () => { try { return localStorage.getItem(keyName); } catch { return null; } };
const modeName = mode => mode === 'flight_deck' ? 'Slate' : 'Zephyr';
const day = 86400000;
export const linkTime = expires => {
  const hours = Math.max(0, Math.ceil((expires - Date.now()) / 3600000));
  return hours >= 24 ? Math.floor(hours / 24) + 'd ' + hours % 24 + 'h' : hours + 'h';
};

export function notebookLibrary({ route, ownerKey, account, update, refresh, notify, mcpChanged }) {
  let key, enabled, localRuntime, rows = [], selected, fresh = false, index = -1, pendingAction, listed = [];
  let focusTimer, activeId, focusId, lastSeen, configured, refreshVersion = 0;
  let folder, folderManifest, manifestPending;
  const name = $('name');
  const popover = $('notebook-popover');
  const channel = (() => { try { return new BroadcastChannel('sitenote-sync'); } catch {} })();
  const options = $('notebook-options');
  const localRows = new Map();
  const openedAt = Date.now();
  const updateStatus = () => {
    $('mcp-connection').hidden = !activeId;
    $('mcp-connection').textContent = !configured ? 'Not configured' :
      Date.now() - (lastSeen || 0) < 180000 ? 'MCP Connected' : 'MCP Ready';
    mcpChanged();
  };
  async function request(path, body, { method, idempotencyKey, credential = key } = {}) {
    const token = account ? await account.getToken() : credential;
    if (!token) throw Error('Sign in to access your notebooks.');
    const headers = { Authorization: 'Bearer ' + token };
    if (body) headers['Content-Type'] = 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const response = await fetch(root + path, { headers, method: method || (body ? 'POST' : 'GET'),
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(Error(data.error || 'Saved notebooks could not be reached.'), { status: response.status, ...data });
    return data;
  }
  async function saveKey(value) {
    key = value;
    try { localStorage.setItem(keyName, value); } catch {}
    void notebookMeta(keyName, value);
  }
  function loadLocalStorageRows() {
    try {
      localRows.clear();
      for (let i = 0; i < localStorage.length; i++) {
        const id = localStorage.key(i);
        if (!id?.startsWith(localPrefix)) continue;
        try {
          const row = JSON.parse(localStorage.getItem(id));
          if (row?.notebook_id && typeof row.project_name === 'string' && /^[\w-]{24,56}$/.test(row.owner_key || '')) {
            if (row.share_expires_at && row.share_expires_at <= Date.now()) row.share_link_status = 'expired';
            localRows.set(row.notebook_id, row);
          }
        } catch { /* An incomplete entry can be restored from its owner page. */ }
      }
    } catch { /* Keep the entries remembered in this page when storage is blocked. */ }
    rows = [...localRows.values()].sort((a, b) => b.last_opened_at - a.last_opened_at);
    if (localRuntime || rows.length) renderLibrary();
    else update();
  }
  async function load() {
    if (localRuntime) {
      loadLocalStorageRows();
      return;
    }
    const version = ++refreshVersion;
    const data = await request('/api/notebooks');
    if (version !== refreshVersion) return;
    if (data.storage === 'browser') {
      localRuntime = enabled = true;
      loadLocalStorageRows();
      return;
    }
    rows = data.notebooks;
    lastSeen = data.mcp_last_seen_at;
    configured = !!activeId && rows.some(row => row.notebook_id === activeId);
    $('developer-sync').hidden = !!account;
    renderLibrary();
    updateStatus();
  }
  function renderLibrary() {
    $('notebook-toggle').hidden = false;
    $('notebook-archived').hidden = !rows.some(row => row.is_archived);
    if (!popover.hidden) renderOptions();
    if ($('archived-dialog').open) renderArchive();
    update();
  }
  function storeLocal(row) {
    localRows.set(row.notebook_id, row);
    try { localStorage.setItem(localPrefix + row.notebook_id, JSON.stringify(row)); } catch {}
  }
  async function rememberLocal(state) {
    await ready;
    if (state.temporary || !localRuntime || !ownerKey || state.role !== 'owner' || !state.roomId) return;
    let previous = localRows.get(state.roomId);
    try { previous = JSON.parse(localStorage.getItem(localPrefix + state.roomId)) || previous; } catch {}
    const preview_source = state.source === 'file' ? 'file_folder' : state.local ? 'localhost' : 'live_url';
    const raw_source = preview_source === 'localhost' ? String(state.port || '') : preview_source === 'live_url' ? state.url : '';
    const row = {
      notebook_id: state.roomId, owner_key: ownerKey, project_name: state.name, project_slug: normalizeProjectSlug(state.name),
      mode: state.mode === 'solo' ? 'flight_deck' : 'client_review', preview_source, raw_source,
      ...normalizeSource(preview_source, raw_source), last_opened_at: Math.max(openedAt, previous?.last_opened_at || 0),
      total_count: state.notes.length, open_count: state.notes.filter(note => note.status === 'open').length,
      share_link_status: !state.guest ? 'none' : state.guestExpiresAt && state.guestExpiresAt <= Date.now() ? 'expired' : 'active',
      share_expires_at: state.guestExpiresAt, active_share_slug: state.guest,
      is_archived: previous?.is_archived || false
    };
    if (JSON.stringify(previous) === JSON.stringify(row)) return;
    storeLocal(row);
    await load();
    changed(state.roomId);
  }
  async function importLegacyOwner(owner) {
    if (rows.some(row => row.notebook_id === owner.slice(0, 32))) return false;
    try { await request('/api/notebooks/import', { owner }); return true; }
    catch { return false; }
  }
  async function importLegacy() {
    const candidates = new Set();
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const name = localStorage.key(i);
        if (!/^(sitenote|scopeshield)\./.test(name) || !/(notebook|room|recent|session|history)/i.test(name)) continue;
        for (const match of (localStorage.getItem(name) || '').matchAll(/(?:\/owner\/|"owner"\s*:\s*")[\w-]{56}/g)) {
          candidates.add(match[0].slice(-56));
        }
      }
    } catch {}
    candidates.delete(ownerKey);
    for (const owner of candidates) await importLegacyOwner(owner);
    if (candidates.size) await load();
  }
  const ready = route === 'r' ? Promise.resolve(false) : (async () => {
    if (window.origin === 'null' || /^\/preview\//.test(location.pathname)) {
      localRuntime = true;
      return false;
    }
    if (account) {
      $('mcp-key-sync').hidden = true;
      if (!account.signedIn()) {
        loadLocalStorageRows();
        return false;
      }
      enabled = true;
      $('pick-folder-label').hidden = typeof window.showDirectoryPicker !== 'function';
      try { await load(); } catch (error) { notify(error.message); }
      return true;
    }
    key = readKey() || await notebookMeta(keyName);
    if (!devKeyPattern.test(key || '')) {
      key = 'sn_dev_' + btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }
    await saveKey(key);
    try { await load(); }
    catch (error) {
      if (error.status === 404) {
        localRuntime = enabled = true;
        await load();
        return false;
      }
      enabled = true;
      return true;
    }
    enabled = true;
    if (localRuntime) return false;
    $('pick-folder-label').hidden = typeof window.showDirectoryPicker !== 'function';
    // Importing can replace the owner's legacy preview URL. Finish it before the review opens the iframe.
    if (ownerKey && !activeId && await importLegacyOwner(ownerKey)) await load().catch(() => {});
    void importLegacy().catch(() => {});
    return true;
  })();

  function input() {
    const form = $('create').elements;
    const source = form.source.value;
    const raw_source = (source === 'url' ? $('url') : source === 'local' ? $('port') : $('folder-label')).value.trim();
    const preview_source = { url: 'live_url', local: 'localhost', file: 'file_folder' }[source];
    const manifest = preview_source === 'file_folder' && folder?.name === raw_source ? folderManifest : undefined;
    return { project_name: name.value.trim(), project_slug: normalizeProjectSlug(name.value), raw_source, preview_source,
      ...normalizeSource(preview_source, raw_source, manifest), folder_manifest: manifest,
      mode: form.mode.value === 'solo' ? 'flight_deck' : 'client_review',
      start_fresh: fresh, selected_notebook_id: selected?.notebook_id };
  }
  function matching() { return matchNotebook(rows, input()); }
  function syncLabel() {
    const message = $('notebook-match');
    const { match, opposite } = matching();
    message.replaceChildren();
    message.hidden = !match && !opposite;
    if (match) {
      message.append('Resuming existing notebook' + (match.share_link_status === 'active' && match.share_expires_at
        ? ' · Active link expires in ' + linkTime(match.share_expires_at) : '') + ' ');
      message.append(button('Start fresh instead', () => startFresh()));
    } else if (opposite) {
      message.append('This source already has a ' + modeName(opposite.mode) + ' notebook. ');
      message.append(button('Switch to resume', () => select(opposite)));
    }
    return match;
  }
  function setOpen(open) {
    popover.hidden = !open;
    name.setAttribute('aria-expanded', String(open));
    $('notebook-toggle').setAttribute('aria-expanded', String(open));
    index = -1;
    pendingAction = undefined;
    if (open) renderOptions();
    else name.removeAttribute('aria-activedescendant');
  }
  function select(row) {
    selected = row;
    fresh = false;
    name.value = row.project_name;
    $('create').elements.mode.value = row.mode === 'flight_deck' ? 'solo' : 'client';
    const source = { live_url: 'url', localhost: 'local', file_folder: 'file' }[row.preview_source];
    $('create').elements.source.value = source;
    (source === 'url' ? $('url') : source === 'local' ? $('port') : $('folder-label')).value = row.raw_source;
    $('notebook-conflict').hidden = true;
    setOpen(false);
    update(true);
    name.focus();
    setOpen(false);
  }
  function startFresh() {
    selected = undefined;
    fresh = true;
    setOpen(false);
    $('notebook-conflict').hidden = true;
    update();
  }
  function button(label, act, className = 'notebook-text-button') {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = className;
    element.textContent = label;
    element.onclick = act;
    return element;
  }
  function iconButton(label, path, act) {
    const element = button('', act, 'notebook-row-action');
    element.setAttribute('aria-label', label);
    element.title = label;
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    const shape = document.createElementNS(icon.namespaceURI, 'path');
    shape.setAttribute('d', path);
    icon.append(shape);
    element.append(icon);
    return element;
  }
  function renderOptions() {
    const query = name.value.trim().toLowerCase();
    const slug = normalizeProjectSlug(query);
    listed = rows.filter(row => !row.is_archived && [row.project_name, row.raw_source, row.normalized_source]
      .some(value => value?.toLowerCase().includes(query) || (slug && normalizeProjectSlug(value || '').includes(slug))));
    if (index >= listed.length) index = -1;
    options.replaceChildren();
    $('notebook-empty').hidden = !!listed.length;
    $('notebook-empty').textContent = query ? 'No matching notebooks' : localRuntime
      ? 'Open an existing owner link to save the notebook here.' : 'No saved notebooks yet';
    for (const [i, row] of listed.entries()) {
      const wrapper = document.createElement('div');
      wrapper.className = 'notebook-option-row';
      wrapper.setAttribute('role', 'presentation');
      const option = button('', () => select(row), 'notebook-option');
      option.tabIndex = -1;
      option.id = 'notebook-option-' + i;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(i === index));
      const headline = document.createElement('strong');
      const details = document.createElement('small');
      const state = document.createElement('span');
      const elapsed = Math.max(0, Date.now() - row.last_opened_at);
      headline.textContent = row.project_name;
      details.textContent = [modeName(row.mode), row.normalized_source || row.raw_source || 'File / folder',
        (row.total_count || 0) + ' notes · ' + (row.open_count || 0) + ' open',
        elapsed < 60000 ? 'Just opened' : (elapsed < 3600000 ? Math.floor(elapsed / 60000) + 'm' :
          elapsed < day ? Math.floor(elapsed / 3600000) + 'h' : Math.floor(elapsed / day) + 'd') + ' ago'].join(' · ');
      details.title = details.textContent;
      state.className = 'notebook-option-status';
      state.textContent = row.mode === 'flight_deck' ? 'Private' : row.share_link_status === 'active'
        ? row.share_expires_at ? 'Active · ' + linkTime(row.share_expires_at) + ' left' : 'Active'
        : row.share_link_status === 'expired' ? 'Link expired' : 'No client link';
      option.append(headline, state, details);
      wrapper.append(option);
      if (pendingAction?.id === row.notebook_id) {
        if (pendingAction.type === 'delete') {
          wrapper.append(
            button('Confirm delete', () => removeNotebook(row), 'notebook-text-button is-danger'),
            button('Cancel', () => { pendingAction = undefined; renderOptions(); })
          );
        } else {
          wrapper.append(
            button('Confirm archive', () => archiveNotebook(row, true)),
            button('Cancel', () => { pendingAction = undefined; renderOptions(); })
          );
        }
      } else {
        if (row.share_link_status === 'active') wrapper.append(iconButton('Copy client link for ' + row.project_name,
          'M9 9h11v11H9zM15 5H5v10', async event => {
            const control = event.currentTarget;
            try {
              await navigator.clipboard.writeText(location.origin + '/r/' + row.active_share_slug);
              control.title = 'Copied';
              setTimeout(() => { control.title = control.getAttribute('aria-label'); }, 1800);
              notify('Client link copied.');
            } catch { notify('Could not copy the client link.'); }
          }));
        wrapper.append(iconButton('Archive ' + row.project_name, 'M4 4h16v4H4zM6 8v12h12V8m-8 4h4',
          () => { pendingAction = { id: row.notebook_id, type: 'archive' }; renderOptions(); $('notebook-option-' + i).nextElementSibling?.focus(); }));
        const delBtn = iconButton('Delete ' + row.project_name, 'M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5',
          () => { pendingAction = { id: row.notebook_id, type: 'delete' }; renderOptions(); $('notebook-option-' + i).nextElementSibling?.focus(); });
        delBtn.classList.add('is-danger');
        wrapper.append(delBtn);
      }
      options.append(wrapper);
    }
    const footer = $('notebook-fresh');
    footer.hidden = !query || !listed.length;
    footer.textContent = '+ Start brand-new notebook “' + name.value.trim() + '”';
  }
  async function deleteNotebookEntry(row) {
    const id = String(row?.notebook_id || row?.id || '');
    if (id) {
      localRows.delete(id);
      try { localStorage.removeItem(localPrefix + id); } catch {}
    }
    if (enabled && id && !localRuntime) {
      try {
        if (!row?.is_archived && !row?.archived) {
          await request('/api/notebooks/' + encodeURIComponent(id) + '/archive', { archived: true });
        }
        await request('/api/notebooks/' + encodeURIComponent(id), undefined, { method: 'DELETE' });
      } catch (error) {
        if (error?.status !== 404) throw error;
      }
      changed(id);
      await load();
    } else {
      loadLocalStorageRows();
    }
  }
  async function removeNotebook(row) {
    try {
      await deleteNotebookEntry(row);
      pendingAction = undefined;
      if (selected?.notebook_id === row.notebook_id) {
        selected = undefined;
        name.value = '';
      }
      notify('Notebook deleted.');
    } catch (error) { notify(error.message); }
  }
  async function archiveNotebook(row, archived) {
    try {
      if (localRuntime) storeLocal({ ...row, is_archived: archived });
      else await request('/api/notebooks/' + row.notebook_id + '/archive', { archived });
      pendingAction = undefined;
      if (selected?.notebook_id === row.notebook_id) selected = undefined;
      changed();
      await load();
    } catch (error) { notify(error.message); }
  }
  function renderArchive() {
    const container = $('archived-list');
    const archived = rows.filter(row => row.is_archived);
    container.replaceChildren();
    if (!archived.length) container.append('No archived notebooks.');
    for (const row of archived) {
      const entry = document.createElement('p');
      entry.append(row.project_name + ' ', button('Restore', () => archiveNotebook(row, false)));
      entry.append(button('Delete permanently', async () => {
        if (!confirm('Permanently delete “' + row.project_name + '”, including all notes and screenshots?')) return;
        await removeNotebook(row);
      }, 'notebook-text-button is-danger'));
      container.append(entry);
    }
  }
  function conflict(row, submit) {
    const dialog = $('notebook-conflict');
    dialog.hidden = false;
    const { raw_source, preview_source } = input();
    const kind = preview_source === 'live_url' ? 'URL' : 'preview source';
    dialog.replaceChildren(button('Resume “' + row.project_name + '” and update its ' + kind + ' to ' + raw_source,
      () => submit({ update_source: true }), 'button dark'),
      button('Create a separate new notebook', () => { startFresh(); submit(); }, 'button'));
    dialog.firstChild.focus();
  }
  const changed = notebookId => channel?.postMessage({ type: 'changed', notebookId });
  if (channel) channel.onmessage = ({ data }) => {
    if (enabled) void load().catch(() => {});
    if (activeId && data?.notebookId === activeId) refresh();
  };
  function setActive(id) {
    if (!id) return;
    activeId = id;
    configured = rows.some(row => row.notebook_id === id);
    updateStatus();
    if (account && !key) void ready.then(async () => {
      if (!rows.some(row => row.notebook_id === id)) return;
      ({ agentKey: key } = await request('/api/dev/agent-key', {}));
      updateStatus();
    }).catch(error => notify(error.message));
    if (focusId !== id) {
      focusId = id;
      heartbeat();
      setInterval(() => { if (!document.hidden && document.hasFocus()) heartbeat(); }, 60000);
    }
  }
  function heartbeat() {
    if (!activeId) return;
    clearTimeout(focusTimer);
    focusTimer = setTimeout(async () => {
      if (!await ready || document.hidden) return;
      try {
        const result = await request('/api/dev/active-notebook', { notebook_id: activeId });
        lastSeen = result.mcp_last_seen_at;
        configured = true;
      } catch (error) { if (error.status === 404) configured = false; }
      updateStatus();
    }, 180);
  }
  function showKeys() {
    $('developer-key').value = key || '';
    $('restore-developer-key').value = '';
    $('developer-sync-status').textContent = '';
    $('developer-sync-dialog').showModal();
  }
  $('developer-sync').onclick = $('mcp-key-sync').onclick = showKeys;
  $('copy-developer-key').onclick = async () => {
    try { await navigator.clipboard.writeText(key); $('developer-sync-status').textContent = 'Developer key copied.'; }
    catch { $('developer-key').type = 'text'; $('developer-key').select(); }
  };
  $('restore-key').onclick = async () => {
    const value = $('restore-developer-key').value.trim();
    const message = $('developer-sync-status');
    if (!devKeyPattern.test(value)) { message.textContent = 'Enter a valid SiteNote developer key.'; return; }
    if (localRuntime) { message.textContent = 'Developer key sync is available on the SiteNote Worker.'; return; }
    try {
      await request('/api/notebooks', undefined, { credential: value });
      await saveKey(value);
      await load();
      heartbeat();
      changed();
      message.textContent = 'Notebooks restored.';
    } catch (error) { message.textContent = error.message; }
  };
  name.addEventListener('focus', () => { if (rows.some(row => !row.is_archived)) setOpen(true); });
  name.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !popover.hidden) { setOpen(false); event.preventDefault(); return; }
    if (event.key === 'Enter' && !popover.hidden && listed[index]) { event.preventDefault(); select(listed[index]); return; }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key) || !rows.some(row => !row.is_archived)) return;
    event.preventDefault();
    if (popover.hidden) setOpen(true);
    if (!listed.length) return;
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    index = (index < 0 && delta < 0 ? listed.length - 1 : index + delta + listed.length) % listed.length;
    renderOptions();
    const option = $('notebook-option-' + index);
    name.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  });
  $('create').addEventListener('input', () => {
    selected = undefined;
    fresh = false;
    $('notebook-conflict').hidden = true;
    if (!popover.hidden) { index = -1; name.removeAttribute('aria-activedescendant'); renderOptions(); }
    update();
  });
  $('notebook-toggle').onclick = () => { const open = popover.hidden; name.focus(); setOpen(open); };
  $('notebook-fresh').onclick = startFresh;
  $('notebook-archived').onclick = () => { renderArchive(); $('archived-dialog').showModal(); };
  $('pick-folder-label').onclick = async () => {
    try {
      const handle = await window.showDirectoryPicker({ mode: 'read', id: 'sitenote-preview' });
      const paths = [];
      async function scan(dir, prefix = '') {
        for await (const [name, entry] of dir.entries()) {
          if (entry.kind === 'directory') await scan(entry, prefix + name + '/');
          else paths.push(prefix + name);
        }
      }
      folder = handle;
      folderManifest = undefined;
      $('folder-label').value = handle.name;
      $('folder-label').dispatchEvent(new Event('input', { bubbles: true }));
      manifestPending = scan(handle).then(() => assetDigest(new Blob([JSON.stringify(paths.sort())]))).then(value => {
        if (folder === handle) { folderManifest = value; update(); }
      }).catch(() => {});
      await manifestPending;
    } catch (error) {
      if (error.name !== 'AbortError') notify('The browser could not remember this folder.');
    }
  };
  document.addEventListener('pointerdown', event => { if (!event.target.closest('.notebook-combobox')) setOpen(false); });
  document.addEventListener('focusin', event => {
    if (!popover.hidden && !event.target.closest('.notebook-combobox')) setOpen(false);
  });
  window.addEventListener('focus', () => {
    heartbeat();
    if (enabled && !route) void load().catch(() => {});
  });
  document.addEventListener('visibilitychange', heartbeat);
  return { ready, input, matching, syncLabel, request, changed, conflict, setActive, rememberLocal,
    list: () => rows.slice(),
    reload: () => load(),
    saveLocal: async row => {
      storeLocal(row);
      if (localRuntime || (account && !account.signedIn())) loadLocalStorageRows();
      else await load();
    },
    deleteNotebook: deleteNotebookEntry,
    localOwner: row => localRuntime ? row?.owner_key : undefined, key: () => configured ? key : undefined,
    readyFolder: () => manifestPending, rememberFolder(id) {
      if (folder?.name === input().raw_source && input().preview_source === 'file_folder') {
        return notebookMeta('folder:' + id, folder);
      }
    } };
}
