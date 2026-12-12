const root = '/__sitenote_notebook';
const screen = document.getElementById('account-screen');
const status = document.getElementById('account-status');
const accountNav = document.getElementById('account-nav');
let clerk, authConfig, inlineAuthActive = false;
export let mode;
export const cloudEnabled = () => !!authConfig?.cloudCapture && signedIn();
const returnKey = 'sitenote.account.return';
const temporaryIntentKey = 'sitenote.account.temporary-intent';
const ownerPath = /^\/owner\/[a-f0-9]{32}[\w-]{24}\/?$/;

const appearance = {
  variables: {
    colorPrimary: '#fff', colorPrimaryForeground: '#111', colorBackground: '#171717',
    colorForeground: '#fff', colorMuted: '#252525', colorMutedForeground: '#bababa',
    colorInput: '#222', colorInputForeground: '#fff', colorNeutral: '#fff',
    colorDanger: '#e0e0e0', colorSuccess: '#fff', colorWarning: '#d6d6d6',
    colorRing: '#e6e6e6', borderRadius: '0.5rem'
  },
  elements: {
    card: { background: '#171717' }, footer: { background: '#171717', filter: 'grayscale(1)' },
    footerAction: { background: '#171717' }, socialButtonsProviderIcon: { filter: 'grayscale(1)' },
    avatarImage: { filter: 'grayscale(1)' }, userButtonAvatarBox: { width: '2.25rem', height: '2.25rem' },
    userButtonTrigger: { minWidth: '44px', minHeight: '44px', justifyContent: 'center' }
  }
};

const authAppearance = {
  options: { socialButtonsPlacement: 'bottom' },
  elements: {
    rootBox: 'account-clerk', cardBox: 'account-clerk-frame', card: 'account-clerk-card',
    header: 'account-clerk-header', headerTitle: 'account-clerk-title', headerSubtitle: 'account-clerk-subtitle'
  }
};

const localization = {
  signIn: { start: { title: 'Sign in to SiteNote', subtitle: 'Open your notebook library.' } },
  signUp: {
    start: { title: 'Create an account', subtitle: 'Save your notebooks and invite reviewers.' },
    emailCode: { subtitle: 'Enter the code we sent to finish creating your SiteNote account.' }
  }
};

function loadUi(frontend) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = frontend + '/npm/@clerk/ui@1/dist/ui.browser.js';
    script.crossOrigin = 'anonymous';
    script.onload = resolve;
    script.onerror = () => reject(Error('Could not load the sign-in controls.'));
    document.head.append(script);
  });
}

function needsClerk() {
  // Account routes and redirects always let Clerk resolve the session.
  if (!['/', '/index.html'].includes(location.pathname) || location.search || location.hash) return true;
  try {
    const cookies = document.cookie;
    if (/(?:^|;\s*)__session(?:_[\w-]+)?=[^;]+/.test(cookies)) return true;
    const lastActive = [...cookies.matchAll(/(?:^|;\s*)__client_uat(?:_[\w-]+)?=([^;]+)/g)];
    if (lastActive.length) return lastActive.some(([, value]) => value !== '0');
    return /(?:^|;\s*)__clerk_db_jwt(?:_[\w-]+)?=[^;]+/.test(cookies);
  } catch { return true; }
}

async function ensureClerk(skipAutoReload = false) {
  if (mode !== 'clerk' || !authConfig) return null;
  if (!clerk) {
    const [{ Clerk }] = await Promise.all([import(root + '/clerk.bundle.js'), loadUi(authConfig.frontend)]);
    clerk = new Clerk(authConfig.publishableKey);
    await clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor }, appearance, localization, telemetry: { disabled: true } });
    const sessionId = clerk.session?.status === 'active' ? clerk.session.id : undefined;
    if (sessionId) mountUserChip();
    clerk.addListener(({ session }) => {
      if (inlineAuthActive) return;
      const activeId = session?.status === 'active' ? session.id : undefined;
      if (activeId !== sessionId) location.replace('/');
    }, { skipInitialEmit: true });
  }
  if (skipAutoReload) inlineAuthActive = true;
  return clerk;
}

function mountUserChip() {
  const button = document.getElementById('account-button');
  if (!button || button.childNodes.length) return;
  clerk.mountUserButton(button, { appearance, userProfileProps: { appearance }, customMenuItems: [{
    label: 'Link sign-in methods',
    onClick: () => {
      if (window.confirm('Link Google or GitHub to this account? Linking cannot merge existing accounts or move notebooks. Continue only if this is the library you want to keep using.')) {
        clerk.openUserProfile({ appearance });
      }
    },
    mountIcon: element => { element.innerHTML = '<svg aria-hidden="true"><use href="#i-link"/></svg>'; },
    unmountIcon: element => element.replaceChildren()
  }, {
    label: 'Open older notebooks', href: '/?library=legacy',
    mountIcon: element => { element.innerHTML = '<svg aria-hidden="true"><use href="#i-folder"/></svg>'; },
    unmountIcon: element => element.replaceChildren()
  }] });
  button.hidden = false;
}

export const ready = (async () => {
  const response = await fetch(root + '/api/auth/config', { signal: AbortSignal.timeout(10000) });
  if (response.status === 404) { mode = 'local'; return; }
  if (!response.ok) throw Error('Could not load sign-in settings.');
  const config = authConfig = await response.json();
  mode = config.mode;
  if (mode !== 'clerk' || !needsClerk()) return;
  await ensureClerk(false);
})();

export async function mountInlineAuth(container, onAuthenticated, auth = 'signin') {
  await ready;
  if (mode !== 'clerk') return { available: false, mode };
  inlineAuthActive = true;
  const instance = await ensureClerk(true);
  if (instance?.session?.status === 'active') {
    mountUserChip();
    await onAuthenticated();
    return { available: true, signedIn: true };
  }
  container.replaceChildren();
  const signup = auth === 'signup';
  const unmount = () => signup ? instance.unmountSignUp(container) : instance.unmountSignIn(container);
  let handled = false;
  const unsubscribe = instance.addListener(async ({ session }) => {
    if (handled || session?.status !== 'active') return;
    handled = true;
    mountUserChip();
    try { unmount(); } catch {}
    await onAuthenticated();
  });
  const props = {
    appearance: authAppearance,
    routing: new URLSearchParams(location.search).has('auth') ? 'hash' : 'virtual',
    signInUrl: '/?auth=signin',
    signUpUrl: '/?auth=signup',
    fallbackRedirectUrl: '/'
  };
  if (signup) instance.mountSignUp(container, props);
  else instance.mountSignIn(container, props);
  return {
    available: true,
    signedIn: false,
    cleanup() {
      inlineAuthActive = false;
      try { unsubscribe?.(); } catch {}
      try { unmount(); } catch {}
    }
  };
}

export const signedIn = () => clerk?.session?.status === 'active';
export const getToken = () => signedIn() ? clerk.session.getToken() : undefined;
export function getUser() {
  if (mode === 'local') {
    return { signedIn: true, local: true, name: 'Local Workspace', email: 'Localhost mode', initial: 'L', imageUrl: '' };
  }
  if (!signedIn()) return { signedIn: false, local: false, name: '', email: '', initial: '', imageUrl: '' };
  const user = clerk.user;
  const email = user?.primaryEmailAddress?.emailAddress || user?.emailAddresses?.[0]?.emailAddress || '';
  const name = user?.fullName || [user?.firstName, user?.lastName].filter(Boolean).join(' ') || user?.username || email || 'SiteNote User';
  return {
    signedIn: true,
    local: false,
    name,
    email: email && email !== name ? email : 'SiteNote Account',
    initial: (name.trim().charAt(0) || 'S').toUpperCase(),
    imageUrl: user?.imageUrl || ''
  };
}
export async function signOut() {
  if (mode === 'clerk' && clerk?.session?.status === 'active') {
    const prevInline = inlineAuthActive;
    inlineAuthActive = true;
    try { await clerk.signOut(); } finally { inlineAuthActive = prevInline; }
    const chip = document.getElementById('account-button');
    if (chip) { chip.replaceChildren(); chip.hidden = true; }
  }
  return { ok: true, mode };
}

export function resumeOwner() {
  try {
    const path = sessionStorage.getItem(returnKey) || '';
    sessionStorage.removeItem(returnKey);
    if (ownerPath.test(path)) {
      location.replace(path);
      return true;
    }
  } catch { /* Sign-in still opens the account library when tab storage is blocked. */ }
}

export function startSignIn(path, temporaryAction) {
  if (ownerPath.test(path || '')) {
    try {
      sessionStorage.setItem(returnKey, path);
      if (temporaryAction) sessionStorage.setItem(temporaryIntentKey, JSON.stringify({ path, action: temporaryAction }));
    } catch { /* Account access still works when tab storage is blocked. */ }
  }
  location.assign('/?auth=signin');
}

export function takeTemporaryIntent() {
  try {
    const intent = JSON.parse(sessionStorage.getItem(temporaryIntentKey));
    if (intent?.path !== location.pathname) return;
    sessionStorage.removeItem(temporaryIntentKey);
    if (['save', 'share'].includes(intent.action)) return intent.action;
  } catch { /* An unavailable intent leaves the temporary notebook open. */ }
}

export function showSignIn(message) {
  document.getElementById('home').hidden = true;
  document.getElementById('session-message').hidden = true;
  if (!message && clerk?.loaded && ownerPath.test(location.pathname)) {
    startSignIn(location.pathname);
    return;
  }
  const preview = document.getElementById('account-preview');
  if (!preview.hasChildNodes()) preview.append(document.querySelector('#home .review-example').cloneNode(true));
  screen.hidden = false;
  document.getElementById('account-skip').onclick = event => {
    event.preventDefault();
    let destination = '/';
    try {
      const path = sessionStorage.getItem(returnKey) || '';
      const intent = JSON.parse(sessionStorage.getItem(temporaryIntentKey));
      if (ownerPath.test(path) && intent?.path === path) destination = path;
      sessionStorage.removeItem(returnKey);
      sessionStorage.removeItem(temporaryIntentKey);
    } catch { /* Opening the home page still works without tab storage. */ }
    location.assign(destination);
  };
  if (message || !clerk?.loaded) {
    accountNav.hidden = true;
    document.getElementById('account-error').hidden = false;
    status.textContent = message || 'The sign-in service did not load. Try again.';
    document.getElementById('account-retry').onclick = () => location.reload();
    return;
  }
  const host = document.getElementById('account-form');
  if (host.childNodes.length) return;
  const signup = new URLSearchParams(location.search).get('auth') === 'signup';
  const authBase = '/';
  document.getElementById('sign-in-link').href = authBase + '?auth=signin';
  document.getElementById('sign-up-link').href = authBase + '?auth=signup';
  document.getElementById(signup ? 'sign-up-link' : 'sign-in-link').setAttribute('aria-current', 'page');
  document.title = signup ? 'Create account | SiteNote' : 'Sign in | SiteNote';
  const props = { appearance: authAppearance, routing: 'hash', signInUrl: authBase + '?auth=signin', signUpUrl: authBase + '?auth=signup',
    fallbackRedirectUrl: authBase };
  if (signup) clerk.mountSignUp(host, props);
  else clerk.mountSignIn(host, props);
}

export async function signedFetch(url, options) {
  const token = await getToken();
  if (!token) return fetch(url, options);
  const headers = new Headers(options?.headers);
  const review = /^Bearer ([\w-]{56})$/i.exec(headers.get('Authorization') || '')?.[1];
  if (review) headers.set('X-SiteNote-Review', review);
  headers.set('Authorization', 'Bearer ' + token);
  return fetch(url, { ...options, headers });
}
