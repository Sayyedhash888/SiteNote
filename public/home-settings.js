const $ = id => document.getElementById(id);
const defaultsKey = 'sitenote.notebook-defaults';

export function setupHomeSettings({ getToken, copy, update }) {
  const dialog = $('home-settings-dialog');
  const tabs = [$('home-mcp-tab'), $('home-defaults-tab'), $('home-appearance-tab')];
  const mode = $('home-default-mode'), source = $('home-default-source'), port = $('home-default-port');
  const endpoint = $('home-mcp-endpoint'), token = $('home-mcp-token'), config = $('home-mcp-config');
  const generate = $('home-generate-mcp-token'), copyConfig = $('home-copy-mcp-config');
  const copyToken = $('home-copy-mcp-token');
  const status = $('home-mcp-status'), defaultsStatus = $('home-defaults-status');
  let request, initialMode = 'client';

  function select(tab) {
    for (const button of tabs) {
      button.setAttribute('aria-selected', String(button === tab));
      button.tabIndex = button === tab ? 0 : -1;
      $(button.getAttribute('aria-controls')).hidden = button !== tab;
    }
  }
  for (const tab of tabs) {
    tab.onclick = () => select(tab);
    tab.onkeydown = event => {
      if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      const direction = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1;
      const target = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) :
        tabs[(tabs.indexOf(tab) + direction + tabs.length) % tabs.length];
      event.preventDefault();
      select(target);
      target.focus();
    };
  }

  function loadDefaults() {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(defaultsKey)); } catch {}
    mode.value = ['client', 'solo'].includes(saved?.mode) ? saved.mode : initialMode;
    source.value = ['url', 'local', 'file'].includes(saved?.source) ? saved.source : 'url';
    port.value = Number.isInteger(saved?.port) && saved.port > 0 && saved.port <= 65535 ? saved.port : '';
    updatePortField();
  }
  function updatePortField() {
    port.disabled = $('home-default-port-field').hidden = source.value !== 'local';
  }
  function applyDefaults() {
    const { elements } = $('create');
    elements.mode.value = mode.value;
    elements.source.value = source.value;
    $('port').value = port.value;
    update();
  }

  function renderConfig() {
    config.value = JSON.stringify({ mcpServers: { sitenote: { type: 'http', url: endpoint.value,
      headers: { Authorization: 'Bearer ' + (token.value || 'YOUR_PERSONAL_API_TOKEN') } } } }, null, 2);
    copyToken.hidden = !token.value;
    generate.hidden = !!token.value;
  }
  async function provision() {
    if (token.value) return true;
    generate.disabled = copyConfig.disabled = true;
    status.textContent = 'Preparing your personal API token…';
    try {
      request ??= getToken();
      const value = await request;
      if (!value || !dialog.open) return false;
      token.value = value;
      renderConfig();
      status.textContent = 'Token ready. Copy your MCP config.';
      return true;
    } catch (error) {
      status.textContent = error.message;
      return false;
    } finally {
      request = undefined;
      generate.disabled = copyConfig.disabled = false;
    }
  }
  $('home-settings-open').onclick = () => {
    select(tabs[0]);
    let current = 'orbit';
    try { current = localStorage.getItem('sitenote.home-mode') === 'classic' ? 'classic' : 'orbit'; } catch {}
    for (const link of $('home-appearance-panel').querySelectorAll('[data-home-mode]')) {
      if (link.dataset.homeMode === current) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    }
    loadDefaults();
    endpoint.value = new URL('/mcp', location.origin).href;
    status.textContent = defaultsStatus.textContent = '';
    renderConfig();
    dialog.showModal();
    tabs[0].focus();
  };
  dialog.addEventListener('close', () => { token.value = ''; renderConfig(); });
  generate.onclick = async () => {
    if (await provision() && dialog.open && tabs[0].getAttribute('aria-selected') === 'true') copyToken.focus();
  };
  $('home-copy-mcp-endpoint').onclick = () => copy(endpoint, 'Endpoint copied.', status);
  copyToken.onclick = () => copy(token, 'Token copied.', status);
  copyConfig.onclick = async () => { if (await provision()) await copy(config, 'Config copied. Keep it private.', status); };
  const testConnection = $('home-test-mcp-config');
  testConnection.onclick = async () => {
    testConnection.disabled = true;
    try {
      if (!await provision()) return;
      status.textContent = 'Checking notebook tools…';
      const response = await fetch(endpoint.value, {
        method: 'POST', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + token.value, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
      });
      if (response.status === 401 || response.status === 403) throw Error('SiteNote rejected this token. Close Settings and generate a current token.');
      if (!response.ok) throw Error('The MCP endpoint returned HTTP ' + response.status + '. Check the hosted SiteNote address.');
      const tools = (await response.json()).result?.tools;
      if (!tools?.some(tool => tool.name === 'create_notebook')) throw Error('This endpoint did not return account notebook tools. Use the account endpoint and personal token.');
      if (dialog.open) status.textContent = 'Connected to SiteNote. This token can access ' + tools.length + ' notebook tools. Copy the config into your MCP client.';
    } catch (error) {
      if (dialog.open) status.textContent = error.message;
    } finally { testConnection.disabled = false; }
  };
  const defaultsForm = $('home-defaults-panel');
  defaultsForm.oninput = () => { defaultsStatus.textContent = ''; };
  source.onchange = updatePortField;
  defaultsForm.onsubmit = event => {
    event.preventDefault();
    const portNumber = Number(port.value);
    try {
      localStorage.setItem(defaultsKey, JSON.stringify({ mode: mode.value, source: source.value,
        port: Number.isInteger(portNumber) && portNumber > 0 && portNumber <= 65535 ? portNumber : null }));
      applyDefaults();
      defaultsStatus.textContent = 'Saved for new notebooks in this browser.';
    } catch { defaultsStatus.textContent = 'This browser could not save your defaults.'; }
  };

  return { show(defaultMode) {
    initialMode = defaultMode;
    $('home-settings-open').hidden = false;
    loadDefaults();
    applyDefaults();
  } };
}
